# banner.ps1 - "ClawdCursor - desktop control in progress" indicator.
#
# A small, always-on-top, borderless pill at the top-center of the monitor the
# agent is working on: a small dotted orb, what the agent is doing ("Typing in Edge"), the
# time since it appeared, and a Stop button. Shown by the daemon while an
# agent is actively driving the desktop, so a human at the machine ALWAYS
# knows automation is live (transparency requirement - same spirit as the
# labeled agent browser window).
#
# Interaction contract with the parent (src/core/banner.ts):
#   - Parent spawns:  powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File banner.ps1
#   - Stop, or a DOUBLE-CLICK anywhere on the banner -> prints "BANNER_STOP" on
#     stdout and exits; the parent stops control (src/core/control.ts stopControl)
#     until the user gives it back. In realtime (after the first MIC line) it is different: Stop prints
#     BANNER_STOP and the pill STAYS UP (the work stops, the pill is realtime's interface), and a double-click is
#     never a stop: on a line of the thread, or on the activity text, it copies that text to the clipboard (the line
#     shows "Copied" for a moment); anywhere else it does nothing.
#   - Parent kills this process to hide the banner.
#   - stdin: "HIDE <ms>" steps aside for an agent's click; "ACTIVITY <text>" replaces
#     the activity text (the first one comes in CLAWD_BANNER_ACTIVITY); "HELD ON" / "HELD OFF"
#     swaps the Pause button for Resume and back; "ORB working|paused|listening" sets the orb's state (class Orb).
#     "MIC idle|listening|transcribing|working|dormant" (clawdcursor realtime) sets what the pill shows: the orb's state (breathing,
#     the listening wave with a blue glow that follows "LEVEL <0..1>", searching, working, breathing dimmer), the status dot and
#     the text; "LINES <json [{t,d}]>" is the thread inside the same panel, under a hairline.
#   - Pause -> prints "BANNER_PAUSE": the parent holds every act of the agent's until
#     Resume -> "BANNER_RESUME" (src/core/control.ts). The pill stays up either way.
#   - PAUSED mode (env CLAWD_BANNER_MODE=paused, set by src/core/pause-gate.ts
#     via banner.ts): the agent handed the desktop to the user. A card with a blue
#     outline, "Waiting for you" (- the app from CLAWD_BANNER_APP), the
#     instruction from CLAWD_BANNER_MESSAGE, and three buttons: Resume
#     (BANNER_RESUME) / Something else / End task (BANNER_END). The click prints
#     that line on stdout and exits. "Something else" opens a text box (the pill
#     takes the keyboard only then, on the user's click); Enter / Send prints
#     BANNER_REPLY <base64 of the UTF-8 text> and exits. No double-click stop here; a double-click on the message
#     copies it. A short system sound plays
#     when it appears (off with CLAWD_PAUSE_SOUND=0).
#     The card: CLAWD_BANNER_CHOICES (JSON array of 2-6 strings) adds one button per option, printing
#     BANNER_CHOICE <index> (only the index; the parent maps it to the text). CLAWD_BANNER_INPUT (JSON
#     {placeholder, multiline}) puts a text box on the card (Send / Enter sends as BANNER_REPLY, "Something else"
#     is then not needed). Both unset = the plain prompt above. "DRAFT <base64 UTF-8>" on stdin (clawdcursor realtime)
#     shows what the person has said so far in that text box; "NOTE <base64 UTF-8>" shows a line in place of the title.
#
# High definition: the pill is per-monitor-v2 DPI aware (sharp on a scaled display; every size goes through Px and is drawn
# again when the monitor's scale changes), and its smooth rounded edge, hairline and shadow are a layered, click-through
# backdrop window under it (class PillBackdrop; the pill's own window region is inset 1.5 DIP). Both are out of every capture.
#
# CRITICAL: the window must NEVER steal focus - it appears WHILE the agent is
# typing/clicking, and an activating window would redirect those keystrokes
# (the exact focus-theft bug class fixed in v1.5.1). WS_EX_NOACTIVATE +
# ShowWithoutActivation make it a zero-focus overlay; clicks still reach it.
#
# The running pill's orb (class Orb, below) is a port of Thinking Orbs by Jakub Antalik (libraries.dev,
# github.com/Jakubantalik/Libraries.dev, packages/thinking-orbs), under this notice:
# Thinking Orbs - MIT License - Copyright (c) 2026 Jakub Antalik
# Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
# documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
# rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
# permit persons to whom the Software is furnished to do so, subject to the following conditions:
# The above copyright notice and this permission notice shall be included in all copies or substantial portions of
# the Software.
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
# WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
# COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
# OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.


$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public class NoActivateBannerForm : Form {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
    [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint affinity);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hWnd, uint cmd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(PT pt, uint flags);
    [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint x, out uint y);
    [StructLayout(LayoutKind.Sequential)] struct PT { public int X, Y; }
    // Per-monitor-v2, for this thread, BEFORE any window exists (as edge-glow.ps1 does): Windows then draws the pill at the
    // screen's real pixels. A process that is not DPI-aware is bitmap-stretched on a scaled display, and its text is blurry.
    public static void EnableDpiAwareness() { try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch { } }
    // The scale (dpi) of the monitor at a point of the virtual screen (physical pixels); 96 when it cannot be read.
    public static int DpiAt(int x, int y) {
        try {
            PT p; p.X = x; p.Y = y;
            uint dx, dy;
            if (GetDpiForMonitor(MonitorFromPoint(p, 2), 0, out dx, out dy) == 0 && dx > 0) return (int)dx;   // MONITOR_DEFAULTTONEAREST, MDT_EFFECTIVE_DPI
        } catch { }
        return 96;
    }
    // The smooth panel behind the pill: its rounded edge, hairline and shadow (class PillBackdrop). The pill itself keeps a
    // window region, inset by a pixel or two, so its jagged edge lies over the backdrop's fill of the same colour.
    public PillBackdrop Back = new PillBackdrop();
    public int Radius = 22;      // the panel's corner radius, in pixels
    public double PxScale = 1.0;   // dpi / 96
    public void SyncBack() {
        if (Back == null || !IsHandleCreated) return;
        try { Back.Place(Bounds, Radius, PxScale, Handle, Visible); } catch { }
    }
    protected override void OnLocationChanged(EventArgs e) { base.OnLocationChanged(e); SyncBack(); }
    protected override void OnSizeChanged(EventArgs e) { base.OnSizeChanged(e); SyncBack(); }
    protected override void OnVisibleChanged(EventArgs e) { base.OnVisibleChanged(e); SyncBack(); }
    protected override void OnFormClosed(FormClosedEventArgs e) { base.OnFormClosed(e); if (Back != null) { Back.Close(); Back.Dispose(); Back = null; } }
    // Another topmost window (or one shown later) can cover the pill: when any visible window is above it, put it back on
    // top - never activating it (SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE), so focus and the reply box are untouched.
    public void KeepOnTop() {
        if (!IsHandleCreated || !Visible) return;
        for (IntPtr w = GetWindow(Handle, 3); w != IntPtr.Zero; w = GetWindow(w, 3)) {   // GW_HWNDPREV
            if (IsWindowVisible(w)) { SetWindowPos(Handle, (IntPtr)(-1), 0, 0, 0, 0, 0x13); SyncBack(); return; }   // HWND_TOPMOST
        }
        // Nothing above it: the backdrop still belongs directly under the pill.
        if (Back != null && Back.IsHandleCreated && GetWindow(Handle, 2) != Back.Handle) SyncBack();   // GW_HWNDNEXT
    }
    // The pill is for the person at the screen, never part of what the agent sees: WDA_EXCLUDEFROMCAPTURE (0x11) leaves
    // it out of every screenshot and OCR capture (Windows 10 2004+; older Windows ignores it). It sat over the app's own
    // toolbar in captures and hid it.
    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        try { SetWindowDisplayAffinity(Handle, 0x11); } catch { }
    }
    // Set while the user types an answer ("Something else"): the pill may then take the keyboard.
    public bool AllowActivate = false;
    // The monitor's scale changed (the pill moved to another screen, or the user changed it): "PillDpiChanged <dpi>" on the UI thread.
    public event Action<int> PillDpiChanged;
    // A click must not activate the pill either: answer WM_MOUSEACTIVATE with
    // MA_NOACTIVATE (the click is still delivered).
    protected override void WndProc(ref Message m) {
        if (m.Msg == 0x0021 && !AllowActivate) { m.Result = (IntPtr)3; return; } // WM_MOUSEACTIVATE -> MA_NOACTIVATE
        if (m.Msg == 0x02E0 && PillDpiChanged != null) {   // WM_DPICHANGED
            int dpi = (int)(m.WParam.ToInt64() & 0xFFFF);
            try { BeginInvoke((Action)(() => PillDpiChanged(dpi))); } catch { }
        }
        base.WndProc(ref m);
    }
    // stdin carries "HIDE <ms>" from the parent just before an agent's click: the pill steps aside so the click reaches
    // the app under it (it sits where browsers keep their tab strip and address bar), then comes back on its own.
    // ...and "ACTIVITY <text>": what the agent is doing now ("Typing in Edge"), raised on the UI thread.
    public event Action<string> ActivityChanged;
    // ...and "HELD ON" / "HELD OFF": the user holds the agent (Pause), so the button offers Resume; and back.
    public event Action<bool> HeldChanged;
    // ...and "ORB <working|paused|listening>": the orb's state.
    public event Action<string> OrbChanged;
    // ...and, for clawdcursor realtime: "MIC <state>", "LEVEL <0..1>" and "LINES <json>".
    public event Action<string> MicChanged;
    public event Action<double> LevelChanged;
    public event Action<string> LinesChanged;
    // ...and, on the pause card: "DRAFT <base64 of the UTF-8 text>", what the person has said so far in answer (realtime).
    public event Action<string> DraftChanged;
    // ...and "NOTE <base64 of the UTF-8 text>": a line of realtime's own in place of the card's title; empty puts the title back.
    public event Action<string> NoteChanged;
    // ...and the right-click menu: "MENU <json>" (what it says). "MENUOPEN", "MENUPICK <id>", "TESTLISTEN" and "TESTPROBE" exist
    // for the pill's own system test only: honoured when the process has CLAWD_BANNER_TEST=1 (read once, here), ignored otherwise.
    public event Action<string> MenuChanged;
    public event Action<string> MenuCommand;
    static readonly bool TestCommands = Environment.GetEnvironmentVariable("CLAWD_BANNER_TEST") == "1";
    System.Windows.Forms.Timer reshow;
    public void StartStdinCommands() {
        var t = new System.Threading.Thread(() => {
            try {
                string line;
                // UTF-8, never the console's code page: "-" and "-" in an ACTIVITY line came out as box-drawing
                // characters (owner, 2026-11-19), because a redirected stdin is read in the OEM code page by default.
                var stdin = new System.IO.StreamReader(Console.OpenStandardInput(), new System.Text.UTF8Encoding(false));
                while ((line = stdin.ReadLine()) != null) {
                    line = line.Trim();
                    int ms;
                    if (line.StartsWith("HIDE ") && int.TryParse(line.Substring(5), out ms)) {
                        try { BeginInvoke((Action)(() => HideFor(ms))); } catch { }
                    } else if (line.StartsWith("ACTIVITY ") && ActivityChanged != null) {
                        string text = line.Substring(9);
                        try { BeginInvoke((Action)(() => ActivityChanged(text))); } catch { }
                    } else if ((line == "HELD ON" || line == "HELD OFF") && HeldChanged != null) {
                        bool on = line == "HELD ON";
                        try { BeginInvoke((Action)(() => HeldChanged(on))); } catch { }
                    } else if (line.StartsWith("ORB ") && OrbChanged != null) {
                        string orb = line.Substring(4).Trim();
                        try { BeginInvoke((Action)(() => OrbChanged(orb))); } catch { }
                    } else if (line.StartsWith("MENU ") && MenuChanged != null) {
                        string json = line.Substring(5);
                        try { BeginInvoke((Action)(() => MenuChanged(json))); } catch { }
                    } else if (TestCommands && (line == "MENUOPEN" || line == "TESTLISTEN" || line == "TESTPROBE" || line.StartsWith("MENUPICK ")) && MenuCommand != null) {
                        string cmd = line;
                        try { BeginInvoke((Action)(() => MenuCommand(cmd))); } catch { }
                    } else if (line.StartsWith("MIC ") && MicChanged != null) {
                        string mic = line.Substring(4).Trim();
                        try { BeginInvoke((Action)(() => MicChanged(mic))); } catch { }
                    } else if (line.StartsWith("LEVEL ") && LevelChanged != null) {
                        double lv;
                        if (double.TryParse(line.Substring(6).Trim(), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out lv))
                            try { BeginInvoke((Action)(() => LevelChanged(lv))); } catch { }
                    } else if (line.StartsWith("LINES ") && LinesChanged != null) {
                        string json = line.Substring(6);
                        try { BeginInvoke((Action)(() => LinesChanged(json))); } catch { }
                    } else if (line.StartsWith("DRAFT ") && DraftChanged != null) {
                        try {
                            string draft = System.Text.Encoding.UTF8.GetString(Convert.FromBase64String(line.Substring(6).Trim()));
                            BeginInvoke((Action)(() => DraftChanged(draft)));
                        } catch { }
                    } else if ((line == "NOTE" || line.StartsWith("NOTE ")) && NoteChanged != null) {
                        try {
                            string note = System.Text.Encoding.UTF8.GetString(Convert.FromBase64String(line.Substring(4).Trim()));
                            BeginInvoke((Action)(() => NoteChanged(note)));
                        } catch { }
                    }
                }
                Environment.Exit(0);   // stdin closed: the parent is gone, and a pill must not outlive it
            } catch { }
        });
        t.IsBackground = true;
        t.Start();
    }
    public void HideFor(int ms) {
        if (reshow == null) {
            reshow = new System.Windows.Forms.Timer();
            reshow.Tick += (s, e) => { reshow.Stop(); if (!IsDisposed) Show(); };
        }
        reshow.Stop();
        Hide();
        reshow.Interval = Math.Max(50, Math.Min(ms, 10000));
        reshow.Start();
    }
    // The user chose to type: drop WS_EX_NOACTIVATE and take the keyboard. Only ever on the user's own click.
    public void TakeKeyboard() {
        AllowActivate = true;
        int ex = GetWindowLong(Handle, -20);           // GWL_EXSTYLE
        SetWindowLong(Handle, -20, ex & ~0x08000000);  // clear WS_EX_NOACTIVATE
        SetForegroundWindow(Handle);
        Activate();
    }
    // Never take focus when shown...
    protected override bool ShowWithoutActivation { get { return true; } }
    // ...or when clicked. WS_EX_NOACTIVATE (0x08000000) + WS_EX_TOPMOST (0x8).
    protected override CreateParams CreateParams {
        get {
            CreateParams p = base.CreateParams;
            p.ExStyle |= 0x08000000; // WS_EX_NOACTIVATE
            p.ExStyle |= 0x00000008; // WS_EX_TOPMOST
            return p;
        }
    }
}

// The smooth panel under the pill: a click-through, layered window (UpdateLayeredWindow, 32-bit premultiplied ARGB) that
// draws the anti-aliased rounded panel, its 1 px hairline and a soft shadow, which a window region cannot (its edge is
// jagged and it casts no shadow). Never activates, out of every capture like the pill, and sits directly under it in the
// z-order. Drawn again only for a new size, radius or scale; moving the pill only moves this window.
public class PillBackdrop : Form {
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int x, y; public POINT(int a, int b) { x = a; y = b; } }
    [StructLayout(LayoutKind.Sequential)] struct SIZE { public int cx, cy; public SIZE(int a, int b) { cx = a; cy = b; } }
    [StructLayout(LayoutKind.Sequential, Pack = 1)] struct BLENDFUNCTION { public byte BlendOp, BlendFlags, SourceConstantAlpha, AlphaFormat; }
    [StructLayout(LayoutKind.Sequential)] struct BITMAPINFOHEADER {
        public int biSize, biWidth, biHeight; public short biPlanes, biBitCount;
        public int biCompression, biSizeImage, biXPelsPerMeter, biYPelsPerMeter, biClrUsed, biClrImportant;
    }
    [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint affinity);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int cmd);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref POINT pptDst, ref SIZE psize,
        IntPtr hdcSrc, ref POINT pptSrc, int crKey, ref BLENDFUNCTION pblend, int dwFlags);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hWnd);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hWnd, IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc, ref BITMAPINFOHEADER bmi, uint usage, out IntPtr bits, IntPtr section, uint offset);

    public PillBackdrop() {
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams {
        get {
            CreateParams p = base.CreateParams;
            p.ExStyle |= 0x00080000;   // WS_EX_LAYERED
            p.ExStyle |= 0x00000020;   // WS_EX_TRANSPARENT (click-through)
            p.ExStyle |= 0x08000000;   // WS_EX_NOACTIVATE
            p.ExStyle |= 0x00000080;   // WS_EX_TOOLWINDOW
            p.ExStyle |= 0x00000008;   // WS_EX_TOPMOST
            return p;
        }
    }
    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        try { SetWindowDisplayAffinity(Handle, 0x11); } catch { }   // WDA_EXCLUDEFROMCAPTURE, as the pill
    }
    protected override void WndProc(ref Message m) {
        if (m.Msg == 0x0021) { m.Result = (IntPtr)3; return; }   // WM_MOUSEACTIVATE -> MA_NOACTIVATE
        base.WndProc(ref m);
    }

    IntPtr memDc, hBitmap, oldBitmap;
    Bitmap bmp;
    int pad, bw, bh, key_w, key_h, key_r;
    double key_s;
    bool shown;

    // Rounded rectangle path (x, y, w, h and r in pixels; r never more than half the short side).
    static GraphicsPath RoundRect(float x, float y, float w, float h, float r) {
        r = Math.Max(0.5f, Math.Min(r, Math.Min(w, h) / 2f));
        float d = r * 2;
        var gp = new GraphicsPath();
        gp.AddArc(x, y, d, d, 180, 90);
        gp.AddArc(x + w - d, y, d, d, 270, 90);
        gp.AddArc(x + w - d, y + h - d, d, d, 0, 90);
        gp.AddArc(x, y + h - d, d, d, 90, 90);
        gp.CloseFigure();
        return gp;
    }

    // The panel: the shadow (about 0 2 8 at low alpha: layers of the panel's shape, each a little larger and a little fainter
    // outside, kept out of the panel itself), the fill (98 %) and the hairline (white, 13 %). Also the right-click menu's.
    public static void PaintPanel(Graphics g, int pad, int w, int h, int radius, double scale) {
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using (GraphicsPath panel = RoundRect(pad, pad, w, h, radius)) {
            g.SetClip(panel, CombineMode.Exclude);
            float step = (float)scale, dy = (float)(2 * scale);
            using (var br = new SolidBrush(Color.FromArgb(9, 0, 0, 0))) {
                for (int i = 8; i >= 1; i--) {
                    float e = i * step;
                    using (GraphicsPath s = RoundRect(pad - e, pad - e + dy, w + 2 * e, h + 2 * e, radius + e)) g.FillPath(br, s);
                }
            }
            g.ResetClip();
            using (var fill = new SolidBrush(Color.FromArgb(250, 23, 28, 39))) g.FillPath(fill, panel);
        }
        float hair = Math.Max(1f, (float)Math.Round(scale));
        using (GraphicsPath edge = RoundRect(pad + hair / 2f, pad + hair / 2f, w - hair, h - hair, radius - hair / 2f))
        using (var pen = new Pen(Color.FromArgb(33, 255, 255, 255), hair)) g.DrawPath(pen, edge);
    }

    // Draw the panel for a pill of w x h pixels: the shadow (about 0 2 8 at low alpha: layers of the panel's shape, each a
    // little larger and a little fainter outside, kept out of the panel itself), the fill (98 %), the hairline (white, 13 %).
    void Render(int w, int h, int radius, double scale) {
        pad = (int)Math.Ceiling(12 * scale);
        bw = w + 2 * pad; bh = h + 2 * pad;
        if (memDc == IntPtr.Zero) { IntPtr sdc = GetDC(IntPtr.Zero); memDc = CreateCompatibleDC(sdc); ReleaseDC(IntPtr.Zero, sdc); }
        if (bmp != null) { bmp.Dispose(); bmp = null; }
        if (hBitmap != IntPtr.Zero) { SelectObject(memDc, oldBitmap); DeleteObject(hBitmap); hBitmap = IntPtr.Zero; }
        BITMAPINFOHEADER bi = new BITMAPINFOHEADER();
        bi.biSize = 40; bi.biWidth = bw; bi.biHeight = -bh; bi.biPlanes = 1; bi.biBitCount = 32;   // top-down 32 bits, BI_RGB
        IntPtr bits;
        hBitmap = CreateDIBSection(IntPtr.Zero, ref bi, 0, out bits, IntPtr.Zero, 0);
        if (hBitmap == IntPtr.Zero) return;
        oldBitmap = SelectObject(memDc, hBitmap);
        // GDI+ draws straight into the DIB, as premultiplied ARGB: what UpdateLayeredWindow wants.
        bmp = new Bitmap(bw, bh, bw * 4, PixelFormat.Format32bppPArgb, bits);
        using (Graphics g = Graphics.FromImage(bmp)) { g.SmoothingMode = SmoothingMode.AntiAlias; g.Clear(Color.Transparent); PaintPanel(g, pad, w, h, radius, scale); }
        key_w = w; key_h = h; key_r = radius; key_s = scale;
    }

    // Put the panel behind a pill at `pill` (pixels), directly under the window `above`; hidden when the pill is.
    public void Place(Rectangle pill, int radius, double scale, IntPtr above, bool show) {
        if (!show) { if (IsHandleCreated && shown) { ShowWindow(Handle, 0); shown = false; } return; }
        IntPtr hwnd = Handle;
        if (pill.Width <= 0 || pill.Height <= 0) return;
        if (pill.Width != key_w || pill.Height != key_h || radius != key_r || scale != key_s || hBitmap == IntPtr.Zero) Render(pill.Width, pill.Height, radius, scale);
        if (hBitmap == IntPtr.Zero) return;
        POINT dst = new POINT(pill.X - pad, pill.Y - pad), src = new POINT(0, 0);
        SIZE size = new SIZE(bw, bh);
        BLENDFUNCTION blend = new BLENDFUNCTION();
        blend.BlendOp = 0; blend.SourceConstantAlpha = 255; blend.AlphaFormat = 1;   // AC_SRC_OVER, AC_SRC_ALPHA
        UpdateLayeredWindow(hwnd, IntPtr.Zero, ref dst, ref size, memDc, ref src, 0, ref blend, 2);   // ULW_ALPHA
        if (!shown) { ShowWindow(hwnd, 4); shown = true; }   // SW_SHOWNOACTIVATE
        SetWindowPos(hwnd, above, 0, 0, 0, 0, 0x13);          // SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE: just under the pill
    }
    protected override void Dispose(bool disposing) {
        if (bmp != null) { bmp.Dispose(); bmp = null; }
        if (hBitmap != IntPtr.Zero) { SelectObject(memDc, oldBitmap); DeleteObject(hBitmap); hBitmap = IntPtr.Zero; }
        if (memDc != IntPtr.Zero) { DeleteDC(memDc); memDc = IntPtr.Zero; }
        base.Dispose(disposing);
    }
}

// One row of the right-click menu (filled by the script's MENU parser): a choice, a separator (Line), a parent with children
// (Kids; its children follow it with Child set).
public class MenuRow {
    public string Id = "", Label = "", Hint = "";
    public bool Checked, Disabled, Fix, Line, Child, Kids;
}

// The pill's right-click menu: one layered window drawn here (the pill's panel look: smooth corners, hairline, soft shadow),
// with its own hover and keyboard focus. The session owns what it says (stdin "MENU <json>"); this only draws it and reports
// a choice (Chosen id -> "CHOOSE <id>" on stdout). Closed, it holds no bitmap and runs no timer. Children open inline under
// their parent, one parent at a time. It takes the keyboard while open (a menu needs it) and gives it back to the user's window.
public class PillMenu : Form {
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int x, y; public POINT(int a, int b) { x = a; y = b; } }
    [StructLayout(LayoutKind.Sequential)] struct SIZE { public int cx, cy; public SIZE(int a, int b) { cx = a; cy = b; } }
    [StructLayout(LayoutKind.Sequential, Pack = 1)] struct BLENDFUNCTION { public byte BlendOp, BlendFlags, SourceConstantAlpha, AlphaFormat; }
    [StructLayout(LayoutKind.Sequential)] struct BITMAPINFOHEADER {
        public int biSize, biWidth, biHeight; public short biPlanes, biBitCount;
        public int biCompression, biSizeImage, biXPelsPerMeter, biYPelsPerMeter, biClrUsed, biClrImportant;
    }
    [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint affinity);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int cmd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref POINT pptDst, ref SIZE psize,
        IntPtr hdcSrc, ref POINT pptSrc, int crKey, ref BLENDFUNCTION pblend, int dwFlags);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hWnd);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hWnd, IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc, ref BITMAPINFOHEADER bmi, uint usage, out IntPtr bits, IntPtr section, uint offset);

    public event Action<string> Chosen;
    public string Face = "Segoe UI", FaceSemi = "Segoe UI Semibold";
    const int W = 260, HeaderH = 46, RowH = 32, LineH = 13, Pad = 6;   // DIP
    string title = "clawdcursor realtime", state = "Starting\u2026", kind = "busy";
    System.Collections.Generic.List<MenuRow> rows = new System.Collections.Generic.List<MenuRow>();
    System.Collections.Generic.List<int> vis = new System.Collections.Generic.List<int>();
    System.Collections.Generic.List<RectangleF> rects = new System.Collections.Generic.List<RectangleF>();
    int openRow = -1, hot = -1, shadow, bw, bh;
    double scale = 1;
    Rectangle anchor, area;
    IntPtr prevFg, memDc, hBitmap, oldBitmap;
    Bitmap bmp;
    bool opened, armed;
    public bool IsOpen { get { return opened; } }

    public PillMenu() {
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
    }
    protected override CreateParams CreateParams {
        get {
            CreateParams p = base.CreateParams;
            p.ExStyle |= 0x00080000;   // WS_EX_LAYERED
            p.ExStyle |= 0x00000080;   // WS_EX_TOOLWINDOW
            p.ExStyle |= 0x00000008;   // WS_EX_TOPMOST
            return p;
        }
    }
    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        try { SetWindowDisplayAffinity(Handle, 0x11); } catch { }   // out of every capture, like the pill
    }
    int S(double v) { return (int)Math.Round(v * scale); }

    // The session's menu (kept while closed; redrawn in place while open, keeping the open parent and the focused row).
    public void SetData(string t, string st, string k, System.Collections.Generic.List<MenuRow> r) {
        string openId = openRow >= 0 && openRow < rows.Count ? rows[openRow].Id : null;
        string hotId = hot >= 0 && hot < vis.Count ? rows[vis[hot]].Id : null;
        title = t; state = st; kind = k; rows = r; openRow = -1; hot = -1;
        for (int i = 0; i < rows.Count; i++) if (openId != null && rows[i].Kids && rows[i].Id == openId) openRow = i;
        if (opened) {
            Rebuild();
            for (int i = 0; i < vis.Count; i++) if (hotId != null && rows[vis[i]].Id == hotId) hot = i;
            Redraw();
        }
    }
    // A choice made without the mouse (the pill's own tests): true when the id is an enabled choice.
    public bool Pick(string id) {
        foreach (MenuRow r in rows) if (r.Id == id && !r.Line && !r.Disabled && !r.Kids) { if (Chosen != null) Chosen(id); return true; }
        return false;
    }
    public void Open(Rectangle pill, Rectangle workArea, double dpiScale) {
        scale = dpiScale; anchor = pill; area = workArea;
        prevFg = GetForegroundWindow();
        openRow = -1; hot = -1; armed = false;
        Rebuild();
        opened = true;
        Redraw();
        ShowWindow(Handle, 5);          // SW_SHOW: a menu takes the keyboard
        SetForegroundWindow(Handle);
        armed = true;
    }
    public void CloseMenu() {
        if (!opened) return;
        opened = false; armed = false;
        ShowWindow(Handle, 0);
        if (bmp != null) { bmp.Dispose(); bmp = null; }
        if (hBitmap != IntPtr.Zero) { SelectObject(memDc, oldBitmap); DeleteObject(hBitmap); hBitmap = IntPtr.Zero; }
        // Back to the window the user was in (only if the menu still holds the keyboard).
        if (prevFg != IntPtr.Zero && GetForegroundWindow() == Handle) SetForegroundWindow(prevFg);
    }
    protected override void OnDeactivate(EventArgs e) { base.OnDeactivate(e); if (armed) CloseMenu(); }
    protected override void Dispose(bool disposing) {
        if (bmp != null) { bmp.Dispose(); bmp = null; }
        if (hBitmap != IntPtr.Zero) { SelectObject(memDc, oldBitmap); DeleteObject(hBitmap); hBitmap = IntPtr.Zero; }
        if (memDc != IntPtr.Zero) { DeleteDC(memDc); memDc = IntPtr.Zero; }
        base.Dispose(disposing);
    }

    // Which rows show: every parent and plain row, and the children of the open parent.
    void Rebuild() {
        vis.Clear();
        int parent = -1;
        for (int i = 0; i < rows.Count; i++) {
            if (!rows[i].Child) { parent = i; vis.Add(i); }
            else if (parent == openRow && openRow >= 0) vis.Add(i);
        }
    }
    bool Choosable(int k) { MenuRow r = rows[vis[k]]; return !r.Line && !r.Disabled; }

    // Draw into a fresh DIB (premultiplied ARGB) and put it on screen, above or below the pill within the work area.
    void Redraw() {
        shadow = (int)Math.Ceiling(12 * scale);
        int pw = S(W);
        int y = S(Pad + HeaderH);
        rects.Clear();
        if (rows.Count > 0) y += S(LineH);
        // A long list on a small screen: the rows move closer, so that Stop and Quit at the end stay on it.
        int lines = 0;
        foreach (int i in vis) if (rows[i].Line) lines++;
        int rowH = S(RowH), left = area.Height - y - S(Pad) - lines * S(LineH), n = vis.Count - lines;
        if (n > 0 && n * rowH > left) rowH = Math.Max(S(18), left / n);
        for (int k = 0; k < vis.Count; k++) {
            int h = rows[vis[k]].Line ? S(LineH) : rowH;
            rects.Add(new RectangleF(S(Pad), y, pw - 2 * S(Pad), h));
            y += h;
        }
        int ph = y + S(Pad);
        bw = pw + 2 * shadow; bh = ph + 2 * shadow;
        if (memDc == IntPtr.Zero) { IntPtr sdc = GetDC(IntPtr.Zero); memDc = CreateCompatibleDC(sdc); ReleaseDC(IntPtr.Zero, sdc); }
        if (bmp != null) { bmp.Dispose(); bmp = null; }
        if (hBitmap != IntPtr.Zero) { SelectObject(memDc, oldBitmap); DeleteObject(hBitmap); hBitmap = IntPtr.Zero; }
        BITMAPINFOHEADER bi = new BITMAPINFOHEADER();
        bi.biSize = 40; bi.biWidth = bw; bi.biHeight = -bh; bi.biPlanes = 1; bi.biBitCount = 32;
        IntPtr bits;
        hBitmap = CreateDIBSection(IntPtr.Zero, ref bi, 0, out bits, IntPtr.Zero, 0);
        if (hBitmap == IntPtr.Zero) return;
        oldBitmap = SelectObject(memDc, hBitmap);
        bmp = new Bitmap(bw, bh, bw * 4, PixelFormat.Format32bppPArgb, bits);
        using (Graphics g = Graphics.FromImage(bmp)) DrawAll(g, pw, ph);
        int x = Math.Max(area.X, Math.Min(anchor.X, area.Right - pw));
        int below = anchor.Bottom + S(6), top = below + ph <= area.Bottom ? below : anchor.Y - S(6) - ph;
        top = Math.Max(area.Y, top);
        POINT dst = new POINT(x - shadow, top - shadow), src = new POINT(0, 0);
        SIZE size = new SIZE(bw, bh);
        BLENDFUNCTION blend = new BLENDFUNCTION();
        blend.BlendOp = 0; blend.SourceConstantAlpha = 255; blend.AlphaFormat = 1;
        UpdateLayeredWindow(Handle, IntPtr.Zero, ref dst, ref size, memDc, ref src, 0, ref blend, 2);
    }

    static GraphicsPath Round(float x, float y, float w, float h, float r) {
        r = Math.Max(0.5f, Math.Min(r, Math.Min(w, h) / 2f));
        float d = r * 2;
        var gp = new GraphicsPath();
        gp.AddArc(x, y, d, d, 180, 90); gp.AddArc(x + w - d, y, d, d, 270, 90);
        gp.AddArc(x + w - d, y + h - d, d, d, 0, 90); gp.AddArc(x, y + h - d, d, d, 90, 90);
        gp.CloseFigure();
        return gp;
    }
    void DrawAll(Graphics g, int pw, int ph) {
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
        g.Clear(Color.Transparent);
        PillBackdrop.PaintPanel(g, shadow, pw, ph, S(16), scale);
        float ox = shadow, oy = shadow;
        Color ink = Color.FromArgb(241, 245, 255), blue = Color.FromArgb(137, 182, 255), amber = Color.FromArgb(251, 191, 36);
        using (Font fSemi = new Font(FaceSemi, (float)(13.5 * scale), FontStyle.Regular, GraphicsUnit.Pixel))
        using (Font fText = new Font(Face, (float)(13 * scale), FontStyle.Regular, GraphicsUnit.Pixel))
        using (Font fSmall = new Font(Face, (float)(11.5 * scale), FontStyle.Regular, GraphicsUnit.Pixel))
        using (StringFormat left = new StringFormat(StringFormatFlags.NoWrap))
        using (StringFormat right = new StringFormat(StringFormatFlags.NoWrap))
        using (var b = new SolidBrush(ink))
        using (var hair = new Pen(Color.FromArgb(33, 255, 255, 255), Math.Max(1f, (float)Math.Round(scale)))) {
            left.LineAlignment = StringAlignment.Center; left.Trimming = StringTrimming.EllipsisCharacter;
            right.LineAlignment = StringAlignment.Center; right.Alignment = StringAlignment.Far; right.Trimming = StringTrimming.EllipsisCharacter;
            // header: the mark, the title, and the state with its dot
            float mx = ox + S(Pad + 8), my = oy + S(Pad + 9), ms = S(28);
            using (GraphicsPath mark = Round(mx, my, ms, ms, S(8))) using (var mb = new SolidBrush(Color.FromArgb(40, 137, 182, 255))) g.FillPath(mb, mark);
            float u = ms / 28f;
            PointF[] arrow = { new PointF(mx + 9 * u, my + 6 * u), new PointF(mx + 9 * u, my + 21 * u), new PointF(mx + 13.5f * u, my + 17 * u), new PointF(mx + 17 * u, my + 24 * u),
                               new PointF(mx + 20 * u, my + 22.5f * u), new PointF(mx + 16.5f * u, my + 16 * u), new PointF(mx + 22 * u, my + 15.5f * u) };
            using (var ab = new SolidBrush(blue)) g.FillPolygon(ab, arrow);
            float tx = mx + ms + S(10);
            using (Font fb = new Font(FaceSemi, (float)(13.5 * scale), FontStyle.Bold, GraphicsUnit.Pixel))
                g.DrawString(title, fb, b, new RectangleF(tx, oy + S(Pad + 5), pw - (tx - ox) - S(Pad + 8), S(18)), left);
            Color dot = kind == "ok" ? Color.FromArgb(22, 183, 125) : kind == "warn" ? Color.FromArgb(245, 158, 11) : Color.FromArgb(48, 140, 255);
            float dsz = S(7), dy = oy + S(Pad + 24) + (S(16) - dsz) / 2f;
            using (var db = new SolidBrush(dot)) g.FillEllipse(db, tx, dy, dsz, dsz);
            using (var sb = new SolidBrush(Color.FromArgb(172, 184, 205)))
                g.DrawString(state, fSmall, sb, new RectangleF(tx + dsz + S(6), oy + S(Pad + 24), pw - (tx - ox) - dsz - S(6) - S(Pad + 8), S(16)), left);
            if (rows.Count > 0) { float ly = oy + S(Pad + HeaderH) + S(6); g.DrawLine(hair, ox + S(Pad + 4), ly, ox + pw - S(Pad + 4), ly); }
            for (int k = 0; k < vis.Count; k++) {
                MenuRow r = rows[vis[k]];
                RectangleF rc = rects[k]; rc.X += ox; rc.Y += oy;
                if (r.Line) { float ly = rc.Y + rc.Height / 2f; g.DrawLine(hair, rc.X + S(4), ly, rc.Right - S(4), ly); continue; }
                bool on = k == hot && !r.Disabled;
                if (on || r.Fix) {
                    using (GraphicsPath hp = Round(rc.X, rc.Y, rc.Width, rc.Height, S(8)))
                    using (var hb = new SolidBrush(r.Fix ? Color.FromArgb(on ? 56 : 28, 245, 158, 11) : Color.FromArgb(36, 137, 182, 255))) g.FillPath(hb, hp);
                }
                Color lc = r.Disabled ? Color.FromArgb(100, 113, 134) : r.Fix ? amber : ink;
                float cy = rc.Y + rc.Height / 2f;
                if (r.Checked) {
                    using (var cp = new Pen(blue, (float)(1.8 * scale))) {
                        cp.StartCap = LineCap.Round; cp.EndCap = LineCap.Round; cp.LineJoin = LineJoin.Round;
                        float cx = rc.X + S(12);
                        g.DrawLines(cp, new PointF[] { new PointF(cx, cy), new PointF(cx + (float)(3.2 * scale), cy + (float)(3.4 * scale)), new PointF(cx + (float)(9 * scale), cy - (float)(3.6 * scale)) });
                    }
                }
                float right0 = rc.Right - S(10);
                if (r.Kids) {
                    using (var cp = new Pen(Color.FromArgb(on ? 200 : 140, 172, 184, 205), (float)(1.6 * scale))) {
                        cp.StartCap = LineCap.Round; cp.EndCap = LineCap.Round; cp.LineJoin = LineJoin.Round;
                        float cx = right0 - S(4);
                        PointF[] ch = openRow == vis[k]
                            ? new PointF[] { new PointF(cx - S(4), cy - S(2)), new PointF(cx, cy + S(2.5)), new PointF(cx + S(4), cy - S(2)) }
                            : new PointF[] { new PointF(cx - S(2), cy - S(4)), new PointF(cx + S(2.5), cy), new PointF(cx - S(2), cy + S(4)) };
                        g.DrawLines(cp, ch);
                    }
                    right0 -= S(18);
                }
                float lx = rc.X + S(10 + 18 + (r.Child ? 16 : 0));
                float hintW = 0;
                if (r.Hint.Length > 0) {
                    hintW = Math.Min(g.MeasureString(r.Hint, fSmall).Width, (right0 - lx) * 0.5f);
                    using (var hb = new SolidBrush(on ? Color.FromArgb(172, 184, 205) : Color.FromArgb(124, 135, 155)))
                        g.DrawString(r.Hint, fSmall, hb, new RectangleF(right0 - hintW, rc.Y, hintW, rc.Height), right);
                }
                using (var lb = new SolidBrush(lc))
                    g.DrawString(r.Label, fText, lb, new RectangleF(lx, rc.Y, Math.Max(1, right0 - hintW - S(8) - lx), rc.Height), left);
            }
        }
    }

    int RowAt(Point p) {
        for (int k = 0; k < rects.Count; k++) {
            RectangleF rc = rects[k]; rc.X += shadow; rc.Y += shadow;
            if (rc.Contains(p) && Choosable(k)) return k;
        }
        return -1;
    }
    protected override void OnMouseMove(MouseEventArgs e) {
        base.OnMouseMove(e);
        int k = RowAt(e.Location);
        if (k != hot && k >= 0) { hot = k; Redraw(); }
    }
    protected override void OnMouseDown(MouseEventArgs e) {
        base.OnMouseDown(e);
        if (e.Button != MouseButtons.Left) return;
        int k = RowAt(e.Location);
        if (k >= 0) Choose(k);
    }
    void Choose(int k) {
        MenuRow r = rows[vis[k]];
        if (r.Disabled || r.Line) return;
        if (r.Kids) {
            int idx = vis[k];
            openRow = openRow == idx ? -1 : idx;
            Rebuild();
            hot = vis.IndexOf(idx);
            Redraw();
            return;
        }
        string id = r.Id;
        CloseMenu();
        if (Chosen != null) Chosen(id);
    }
    void Step(int dir, bool ends) {
        if (vis.Count == 0) return;
        int k = hot;
        if (ends) { k = dir > 0 ? vis.Count : -1; }
        for (int n = 0; n < vis.Count; n++) {
            k += dir;
            if (k < 0) k = vis.Count - 1; else if (k >= vis.Count) k = 0;
            if (Choosable(k)) { hot = k; Redraw(); return; }
        }
    }
    protected override void OnKeyDown(KeyEventArgs e) {
        base.OnKeyDown(e);
        e.Handled = true;
        switch (e.KeyCode) {
            case Keys.Escape: CloseMenu(); break;
            case Keys.Down: Step(1, false); break;
            case Keys.Up: Step(-1, false); break;
            case Keys.Home: Step(1, true); break;
            case Keys.End: Step(-1, true); break;
            case Keys.Enter: case Keys.Space: if (hot >= 0) Choose(hot); break;
            case Keys.Right: if (hot >= 0 && rows[vis[hot]].Kids && openRow != vis[hot]) Choose(hot); break;
            case Keys.Left: if (openRow >= 0) { int idx = openRow; openRow = -1; Rebuild(); hot = vis.IndexOf(idx); Redraw(); } break;
            default: e.Handled = false; break;
        }
    }
    // A typed letter: the next row (after the focused one, round) whose label starts with it.
    protected override void OnKeyPress(KeyPressEventArgs e) {
        base.OnKeyPress(e);
        if (!char.IsLetterOrDigit(e.KeyChar)) return;
        string c = e.KeyChar.ToString();
        for (int n = 1; n <= vis.Count; n++) {
            int k = (hot + n + vis.Count) % vis.Count;
            if (Choosable(k) && rows[vis[k]].Label.StartsWith(c, StringComparison.CurrentCultureIgnoreCase)) { hot = k; Redraw(); e.Handled = true; return; }
        }
    }
}

// The orb's geometry: a port of Thinking Orbs by Jakub Antalik (libraries.dev, github.com/Jakubantalik/Libraries.dev,
// packages/thinking-orbs, MIT License, Copyright (c) 2026 Jakub Antalik; the notice is in full at the top of this file and in
// scripts/THIRD_PARTY_NOTICES.md). Only what the pill shows, at the library's 20 px preset: working (orbits.ts), searching (globe,
// lattice.ts), listening (wave, lattice.ts) and breathing (ring, ribbon.ts with faceOn). The numbers are the
// library's resolved presets (spec/orbs-golden.json "resolved"); Frame() returns the library's frame (core.ts finalizeFrame):
// x, y, z, radius, ink, alpha for each dot, far to near, and src/__tests__/banner-orb.system.test.ts checks it against that
// golden data. Ink is the library's: on a dark ground a dot is (1 - ink) grey.
public static class OrbEngine {
    struct Dot { public double x, y, z, r, w, a; }
    public static double Speed(string state) {
        switch (state) { case "searching": return 2.665; case "listening": return 3.998; case "breathing": return 3.78; default: return 3.9; }
    }
    static double Hash(double a, double b) { double h = Math.Sin(a * 12.9898 + b * 78.233) * 43758.5453; return h - Math.Floor(h); }
    static double Round(double v) { return Math.Floor(v + 0.5); }   // JavaScript's Math.round: halves go up
    static double AngleDelta(double a, double b) { return Math.Atan2(Math.Sin(a - b), Math.Cos(a - b)); }
    // The shared spin + tilt + orthographic projection (core.ts makeProj).
    static void Proj(double yaw, double tilt, double cx, double cy, double scale, double x, double y, double z, out double px, out double py, out double pz) {
        double st = Math.Sin(tilt), ct = Math.Cos(tilt), sy = Math.Sin(yaw), cyw = Math.Cos(yaw);
        double x1 = x * cyw + z * sy, z1 = -x * sy + z * cyw, y1 = y * ct - z1 * st, z2 = y * st + z1 * ct;
        px = cx + x1 * scale; py = cy - y1 * scale; pz = z2;
    }
    static void Add(System.Collections.Generic.List<Dot> l, double x, double y, double z, double r, double w, double a) {
        Dot d; d.x = x; d.y = y; d.z = z; d.r = r; d.w = w; d.a = a; l.Add(d);
    }
    // One frame: [x, y, z, r, ink, alpha] per dot, z ascending (draw order). `size` is the library's px size (20), t its clock
    // (the seconds times Speed(state)).
    public static double[] Frame(string state, double size, double t) {
        var dots = new System.Collections.Generic.List<Dot>();
        double rs = Math.Pow(size / 300.0, 0.6);   // radiusScale, rsPow .6
        double cx = size / 2, cy = size / 2;
        double px, py, pz;
        if (state == "searching") {
            // globe: latRings 6, lonDensity 14, rBase 1.05, rDepth 2.975, rBoost 1, ink .62 - .54 depth, scanMul 4.335, dimBase .45
            double spin = 0.5, radius = (size / 2) * 0.82, tilt = 0.4 + 0.06 * Math.Sin(t * 0.35);
            double scan = t * (spin + (1.7 - spin) * 4.335);
            for (int li = 0; li <= 6; li++) {
                double lat = -Math.PI / 2 + (li / 6.0) * Math.PI, cl = Math.Cos(lat), sl = Math.Sin(lat);
                int lons = (int)Math.Max(1, Round(Math.Abs(cl) * 14));
                for (int lj = 0; lj < lons; lj++) {
                    double lon = ((double)lj / lons) * 2 * Math.PI;
                    Proj(t * spin, tilt, cx, cy, radius, cl * Math.Cos(lon), sl, cl * Math.Sin(lon), out px, out py, out pz);
                    double depth = (pz + 1) / 2, d = AngleDelta(lon + t * spin, scan), boost = Math.Exp(-(d * d) / 0.18) * Math.Max(0, pz);
                    Add(dots, px, py, pz, (1.05 + 2.975 * depth + 1.0 * boost) * rs, 0.62 - 0.54 * depth, 0.45 + (1 - 0.45) * Math.Min(1, boost));
                }
            }
        } else if (state == "listening") {
            // wave: rings 5, lonDensity 13, rBase .96, rDepth 2.72
            double R = (size / 2) * 0.874;
            for (int ri = 0; ri <= 5; ri++) {
                double lat = -Math.PI / 2 + (ri / 5.0) * Math.PI, cl = Math.Cos(lat), sl = Math.Sin(lat);
                double w = 0.62 * Math.Sin(t * 2.1 - ri * 0.52) + 0.38 * Math.Sin(t * 1.27 + ri * 0.83);
                double rr = R * (0.88 + 0.105 * w), crest = Math.Max(0, w);
                int lons = (int)Math.Max(1, Round(Math.Abs(cl) * 13));
                for (int lj = 0; lj < lons; lj++) {
                    double lon = ((double)lj / lons) * 2 * Math.PI;
                    Proj(t * 0.18, 0.38, cx, cy, 1, cl * Math.Cos(lon) * rr, sl * rr, cl * Math.Sin(lon) * rr, out px, out py, out pz);
                    double depth = (pz / R + 1) / 2;
                    Add(dots, px, py, pz, (0.96 + 2.72 * depth) * (1 + 0.4 * crest) * rs, 0.66 - 0.56 * depth - 0.1 * crest, 1);
                }
            }
        } else if (state == "breathing") {
            // ring (ribbon.ts faceOn): lanes 2 x bandMul 3.968, segs 15, rBase 1.7842, rDepth 2.7574, wobMul .565, no spin, no ghost sphere
            double R = (size / 2) * 0.78, camTilt = 0.3, wobMul = 0.565;
            double ya = 0, ta = -camTilt;
            double ux = Math.Cos(ya), uy = 0, uz = Math.Sin(ya);
            double vx = -uz * Math.Sin(ta), vy = Math.Cos(ta), vz = ux * Math.Sin(ta);
            double nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
            double baseR = R / (1 + 0.85 * (0.23 * wobMul));
            int lanes = (int)Math.Max(1, Round(2 * 3.968)), segs = 15;
            for (int w = 0; w < lanes; w++) {
                double laneOff = (w - (lanes - 1) / 2.0) * 0.075, edge = Math.Abs(w - (lanes - 1) / 2.0) / Math.Max(1, (lanes - 1) / 2.0);
                for (int k = 0; k < segs; k++) {
                    double a = ((double)k / segs) * 2 * Math.PI;
                    double wob = (0.16 * Math.Sin(a * 3 - t * 1.7 + w * 0.22) + 0.07 * Math.Sin(a * 5 + t * 1.1)) * wobMul;
                    double x = ux * Math.Cos(a) + vx * Math.Sin(a) + nx * laneOff, y = uy * Math.Cos(a) + vy * Math.Sin(a) + ny * laneOff, z = uz * Math.Cos(a) + vz * Math.Sin(a) + nz * laneOff;
                    double l = Math.Sqrt(x * x + y * y + z * z), rr = baseR * (1 + wob);
                    Proj(0, camTilt, cx, cy, 1, x / l * rr, y / l * rr, z / l * rr, out px, out py, out pz);
                    double depth = (pz / R + 1) / 2;
                    Add(dots, px, py, pz, (1.7842 + 2.7574 * depth) * (1 - 0.25 * edge) * rs, 0.52 - 0.44 * depth + 0.18 * edge, 0.4 + 0.6 * depth);
                }
            }
        } else {
            // orbits (working): orbitN 3, ghostN 10, ghostR 2.16, ghostA .5, particles 3, partR 2.88, partRDepth 3.84
            double R = (size / 2) * 0.82;
            for (int orbit = 0; orbit < 3; orbit++) {
                double h1 = Hash(orbit, 1.7), h2 = Hash(orbit, 5.2), h3 = Hash(orbit, 8.9);
                double ro = R * (0.45 + 0.52 * h1), th = h1 * 2 * Math.PI, phi = Math.Acos(2 * h2 - 1);
                double nx = Math.Sin(phi) * Math.Cos(th), ny = Math.Cos(phi), nz = Math.Sin(phi) * Math.Sin(th);
                double ux = -ny, uy = nx, uz = 0, ul = Math.Max(1e-6, Math.Sqrt(ux * ux + uy * uy));
                ux /= ul; uy /= ul;
                double vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux;
                double speed = (0.25 + 0.55 * h3) * (h3 > 0.5 ? 1 : -1);
                for (int k = 0; k < 10; k++) {   // the ghost path
                    double a = (k / 10.0) * 2 * Math.PI, ca = Math.Cos(a), sa = Math.Sin(a);
                    Proj(t * 0.12, 0.3, cx, cy, 1, (ux * ca + vx * sa) * ro, (uy * ca + vy * sa) * ro, (uz * ca + vz * sa) * ro, out px, out py, out pz);
                    double depth = (pz / ro + 1) / 2;
                    Add(dots, px, py, pz, 2.16 * rs, 0.72, 0.5 * (0.4 + 0.6 * depth));
                }
                for (int m = 0; m < 3; m++) {   // the particles doing the work
                    double a = t * speed + (m / 3.0) * 2 * Math.PI + h2 * 6, ca = Math.Cos(a), sa = Math.Sin(a);
                    Proj(t * 0.12, 0.3, cx, cy, 1, (ux * ca + vx * sa) * ro, (uy * ca + vy * sa) * ro, (uz * ca + vz * sa) * ro, out px, out py, out pz);
                    double depth = (pz / ro + 1) / 2;
                    Add(dots, px, py, pz, (2.88 + 3.84 * depth) * rs, 0.3 - 0.22 * depth, 1);
                }
            }
        }
        // finalizeFrame: nothing invisible, no radius under .3, far to near (a stable sort)
        var keep = new System.Collections.Generic.List<Dot>();
        foreach (Dot d0 in dots) { if (d0.a < 0.02) continue; Dot d = d0; d.r = Math.Max(0.3, d.r); keep.Add(d); }
        for (int i = 1; i < keep.Count; i++) {
            Dot cur = keep[i]; int j = i - 1;
            while (j >= 0 && keep[j].z > cur.z) { keep[j + 1] = keep[j]; j--; }
            keep[j + 1] = cur;
        }
        var res = new double[keep.Count * 6];
        for (int i = 0; i < keep.Count; i++) { Dot d = keep[i]; res[6 * i] = d.x; res[6 * i + 1] = d.y; res[6 * i + 2] = d.z; res[6 * i + 3] = d.r; res[6 * i + 4] = d.w; res[6 * i + 5] = d.a; }
        return res;
    }
}

// The pill's orb, on the OrbEngine above: the library's dark theme (light dots on the pill's dark panel), the 20 px preset
// drawn at the pill's size (Px, 30 DIP at the screen's scale) with anti-aliased GDI+ ellipses, at about 30 frames a second,
// only while it is on screen. State is the library's:
//   working    the orbits: the agent is at work (the normal pill, a realtime task)
//   searching  the globe: realtime transcribing
//   listening  the wave: realtime listening, and the card that waits for the user
//   breathing  the ring: realtime idle and dormant (Alpha lower when dormant)
//   paused     the frame stops where it was, dimmer ("ORB paused": the user paused the agent or took over)
// With Glow (realtime listening) a soft blue radial glow sits behind the orb, 0.15 + 0.45 x Level, eased. Where the OS is
// set to reduce motion (SPI_GETCLIENTAREAANIMATION) there is one still frame (the library's t = 0.6).
// "ORB <state>" on the pill's stdin sets it.
public class Orb : Control {
    [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action, uint param, out bool value, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hWnd);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hWnd, IntPtr dc);
    [DllImport("gdi32.dll")] static extern int SetDIBitsToDevice(IntPtr dc, int x, int y, int w, int h, int sx, int sy, int first, int lines, int[] bits, int[] info, uint usage);
    string mode = "working";
    bool frozen = false;
    double frozenT = 0.6, glowNow = 0, level = 0;
    readonly System.Diagnostics.Stopwatch clock = new System.Diagnostics.Stopwatch();
    System.Windows.Forms.Timer tick;
    public int Px = 30;           // the orb's diameter in pixels (the control is larger: the glow needs room)
    public bool Glow = false;
    double alpha = 1;
    int[] canvas = new int[1];    // the control's pixels, 0x00RRGGBB, drawn here and put on screen in one piece
    float[] falloff = new float[1];
    int[] ground = new int[1];
    int groundBack = -1;
    double groundGlow = -1;
    int[] header = new int[10];
    int cw, ch;
    public double Alpha { get { return alpha; } set { alpha = Math.Max(0, Math.Min(1, value)); Invalidate(); } }
    public double Level { get { return level; } set { level = Math.Max(0, Math.Min(1, value)); } }
    public string State {
        get { return frozen ? "paused" : mode; }
        set {
            if (value == "paused") { if (!frozen) { frozenT = Now(); frozen = true; Invalidate(); } return; }
            if (value != "working" && value != "searching" && value != "listening" && value != "breathing") value = "working";
            if (value == mode && !frozen) return;
            mode = value; frozen = false;
            Pace();
            Invalidate();
        }
    }
    // About 30 frames a second while it listens, transcribes or works; idle and dormant (most of a realtime session) breathe at
    // about 4, which still visibly moves and costs next to nothing.
    void Pace() { if (tick != null) tick.Interval = mode == "breathing" ? 250 : 33; }
    double Now() { return tick == null ? 0.6 : clock.Elapsed.TotalSeconds * OrbEngine.Speed(mode); }
    public Orb() {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.Opaque, true);
        SetStyle(ControlStyles.Selectable, false);
        Size = new Size(44, 44);
        bool animate;
        if (SystemParametersInfo(0x1042, 0, out animate, 0) && !animate) return;
        clock.Start();
        tick = new System.Windows.Forms.Timer();
        tick.Interval = 33;
        // Straight to the control's pixels: a frame through WM_PAINT and GDI+ ellipses cost several times the drawing itself.
        tick.Tick += (s, e) => {
            if (!IsHandleCreated || !Visible) return;
            double target = Glow ? 0.15 + 0.45 * level : 0;
            bool settled = Math.Abs(glowNow - target) < 0.002;
            glowNow += (target - glowNow) * 0.2;
            if (frozen && settled) return;   // a stopped orb costs nothing
            Draw();
            IntPtr dc = GetDC(Handle);
            if (dc == IntPtr.Zero) return;
            SetDIBitsToDevice(dc, 0, 0, cw, ch, 0, 0, 0, ch, canvas, header, 0);
            ReleaseDC(Handle, dc);
        };
    }
    // Animating only while it is on screen (the pill hidden for an agent's click, or closed, stops the clock's timer).
    protected override void OnVisibleChanged(EventArgs e) {
        base.OnVisibleChanged(e);
        if (tick == null) return;
        if (Visible) tick.Start(); else tick.Stop();
    }
    protected override void Dispose(bool disposing) {
        if (disposing && tick != null) tick.Dispose();
        base.Dispose(disposing);
    }
    protected override void OnPaint(PaintEventArgs e) {
        Draw();
        IntPtr dc = e.Graphics.GetHdc();
        SetDIBitsToDevice(dc, 0, 0, cw, ch, 0, 0, 0, ch, canvas, header, 0);
        e.Graphics.ReleaseHdc(dc);
    }
    void Remake() {
        cw = Math.Max(1, Width); ch = Math.Max(1, Height);
        canvas = new int[cw * ch];
        falloff = new float[cw * ch];
        double rad = Math.Min(cw, ch) / 2.0;
        for (int y = 0; y < ch; y++) for (int x = 0; x < cw; x++) {
            double dx = x + 0.5 - cw / 2.0, dy = y + 0.5 - ch / 2.0;
            falloff[y * cw + x] = (float)Math.Max(0, 1 - Math.Sqrt(dx * dx + dy * dy) / rad);   // the radial glow's linear fade
        }
        header = new int[] { 40, cw, -ch, 1 | (32 << 16), 0, 0, 0, 0, 0, 0 };   // BITMAPINFOHEADER: top-down, 32 bits
    }
    // One frame, into the canvas: the panel colour, the glow, then the dots far to near. Each pixel by how much of it a dot
    // covers (a dot smaller than a pixel covers that much of it), as light grey on the dark panel: the library's dark theme.
    void Draw() {
        if (canvas.Length != Width * Height || cw != Width) Remake();
        int back = BackColor.ToArgb() & 0xFFFFFF;
        int br = (back >> 16) & 255, bg = (back >> 8) & 255, bb = back & 255;
        // The ground (panel + glow) is drawn again only when the glow has moved: it settles between LEVEL changes.
        double gl = glowNow > 0.01 ? Math.Min(1, glowNow) : 0;
        if (ground.Length != canvas.Length || back != groundBack || Math.Abs(gl - groundGlow) > 0.004 || (gl == 0) != (groundGlow == 0)) {
            if (ground.Length != canvas.Length) ground = new int[canvas.Length];
            groundBack = back; groundGlow = gl;
            for (int i = 0; i < ground.Length; i++) {
                double a = gl * falloff[i];
                ground[i] = a <= 0 ? back : (((int)(br + (48 - br) * a) << 16) | ((int)(bg + (140 - bg) * a) << 8) | (int)(bb + (255 - bb) * a));
            }
        }
        Buffer.BlockCopy(ground, 0, canvas, 0, canvas.Length * 4);
        double[] d = OrbEngine.Frame(mode, 20, frozen ? frozenT : Now());
        double k = Px / 20.0, a0 = frozen ? 0.55 * alpha : alpha, cx = cw / 2.0, cy = ch / 2.0;
        for (int i = 0; i + 5 < d.Length; i += 6) {
            double x = cx + (d[i] - 10) * k, y = cy + (d[i + 1] - 10) * k, r = d[i + 3] * k;
            double al = Math.Min(1, d[i + 5] * a0) * Math.Min(1, Math.PI * r * r);
            int gray = (int)Math.Round((1 - Math.Min(1, Math.Max(0, d[i + 4]))) * 255);
            for (int py = Math.Max(0, (int)(y - r - 1)); py <= Math.Min(ch - 1, (int)(y + r + 1)); py++) {
                for (int px = Math.Max(0, (int)(x - r - 1)); px <= Math.Min(cw - 1, (int)(x + r + 1)); px++) {
                    double ex = px + 0.5 - x, ey = py + 0.5 - y, cover = r + 0.5 - Math.Sqrt(ex * ex + ey * ey);
                    if (cover <= 0) continue;
                    int a = (int)(256 * al * Math.Min(1, cover)), c = canvas[py * cw + px];
                    int cr = (c >> 16) & 255, cg = (c >> 8) & 255, cb = c & 255;
                    canvas[py * cw + px] = ((cr + ((gray - cr) * a >> 8)) << 16) | ((cg + ((gray - cg) * a >> 8)) << 8) | (cb + ((gray - cb) * a >> 8));
                }
            }
        }
    }
}

// The 6 px status dot before the brand line: green while the mic records, blue while working, grey when idle or dormant.
public class StatusDot : Control {
    Color dot = Color.Gray;
    public Color Dot { get { return dot; } set { if (dot != value) { dot = value; Invalidate(); } } }
    public StatusDot() {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        SetStyle(ControlStyles.Selectable, false);
    }
    protected override void OnPaint(PaintEventArgs e) {
        e.Graphics.Clear(BackColor);
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        using (var b = new SolidBrush(dot)) e.Graphics.FillEllipse(b, 0f, 0f, Width, Height);
    }
}

// A button that never takes focus (a Button would, and the pill must not pull focus from the user's window): a rounded
// rectangle (Corner pixels; 0 = fully round) with a drawn icon (Glyph: pause, play, stop; paths, not font glyphs) or its text.
// The hover is its own: no script in the way.
public class PillButton : Control {
    Color fill = Color.Transparent, hoverFill = Color.Transparent, ink = Color.White;
    string glyph = "";
    bool hover = false;
    public int Corner = 0, PadX = 0;
    public bool LeftAlign = false;
    public Color Fill { get { return fill; } set { fill = value; Invalidate(); } }
    public Color HoverFill { get { return hoverFill; } set { hoverFill = value; Invalidate(); } }
    public Color Ink { get { return ink; } set { ink = value; Invalidate(); } }
    public string Glyph { get { return glyph; } set { glyph = value ?? ""; Invalidate(); } }
    public PillButton() {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        SetStyle(ControlStyles.Selectable, false);
        Cursor = Cursors.Hand;
    }
    public void PerformClickTest() { OnClick(EventArgs.Empty); }   // the pill's own tests
    MouseButtons lastButton = MouseButtons.Left;
    protected override void OnMouseDown(MouseEventArgs e) { lastButton = e.Button; base.OnMouseDown(e); }
    // A right-click is the pill's menu, never a press of Pause or Stop.
    protected override void OnClick(EventArgs e) { if (lastButton == MouseButtons.Left) base.OnClick(e); }
    protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); hover = true; Invalidate(); }
    protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); hover = false; Invalidate(); }
    protected override void OnTextChanged(EventArgs e) { base.OnTextChanged(e); Invalidate(); }
    static GraphicsPath Round(float x, float y, float w, float h, float r) {
        r = Math.Max(0.5f, Math.Min(r, Math.Min(w, h) / 2f));
        float d = r * 2;
        var gp = new GraphicsPath();
        gp.AddArc(x, y, d, d, 180, 90); gp.AddArc(x + w - d, y, d, d, 270, 90);
        gp.AddArc(x + w - d, y + h - d, d, d, 0, 90); gp.AddArc(x, y + h - d, d, d, 90, 90);
        gp.CloseFigure();
        return gp;
    }
    protected override void OnPaint(PaintEventArgs e) {
        Graphics g = e.Graphics;
        g.Clear(BackColor);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        float w = Width, h = Height;
        using (GraphicsPath body = Round(0, 0, w, h, Corner > 0 ? Corner : Math.Min(w, h) / 2f))
        using (var b = new SolidBrush(hover ? hoverFill : fill)) g.FillPath(b, body);
        if (glyph.Length == 0) {
            TextFormatFlags f = TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis
                | (LeftAlign ? TextFormatFlags.Left : TextFormatFlags.HorizontalCenter);
            TextRenderer.DrawText(g, Text, Font, new Rectangle(PadX, 0, Math.Max(1, Width - 2 * PadX), Height), ink, f);
            return;
        }
        float u = Math.Min(w, h) / 28f, cx = w / 2f, cy = h / 2f;
        using (var b = new SolidBrush(ink)) {
            if (glyph == "pause") {
                float bw = 3.4f * u, gap = 3.6f * u, bh = 11f * u;
                foreach (float x in new float[] { cx - gap / 2f - bw, cx + gap / 2f })
                    using (GraphicsPath bar = Round(x, cy - bh / 2f, bw, bh, 1.2f * u)) g.FillPath(b, bar);
            } else if (glyph == "stop") {
                float s = 9.6f * u;
                using (GraphicsPath sq = Round(cx - s / 2f, cy - s / 2f, s, s, 2.4f * u)) g.FillPath(b, sq);
            } else if (glyph == "play") {
                PointF[] tri = { new PointF(cx - 3.2f * u, cy - 5.4f * u), new PointF(cx - 3.2f * u, cy + 5.4f * u), new PointF(cx + 5.4f * u, cy) };
                using (var pen = new Pen(ink, 1.8f * u)) { pen.LineJoin = LineJoin.Round; g.FillPolygon(b, tri); g.DrawPolygon(pen, tri); }
            }
        }
    }
}

// The text rules of a thread line, with no window and no font: how a line too long for its slot is broken into rows, and how
// its roll is timed. The same rules as src/core/pill-text.ts and scripts/mac/overlay.swift (wrapRows, rollPosition); the tests
// run this class against them (pill-text.system.test.ts). `measure` gives the width of a text in pixels.
public static class PillText {
    // One character: two UTF-16 units when it is a surrogate pair, so an emoji is never cut in half.
    static int Step(string s, int i) { return (char.IsHighSurrogate(s[i]) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1])) ? 2 : 1; }
    // Greedy word wrap into rows that fit `width`. Row 1 leaves room for the "You:" label (labelW) and keeps the space after
    // it. A word wider than a row is broken inside, never dropped and never clipped; a word that fits a row but not beside the
    // label goes whole on row 2.
    public static System.Collections.Generic.List<string> Wrap(string source, int width, int labelW, Func<string, int> measure) {
        var rows = new System.Collections.Generic.List<string>();
        string lead = source.StartsWith(" ") ? " " : "";
        string t = source.TrimStart(' ');
        int full = Math.Max(1, width);
        int first = Math.Max(1, width - labelW - (lead.Length > 0 ? measure(lead) : 0));
        string line = "";
        foreach (string word in t.Split(' ')) {
            int avail = rows.Count == 0 ? first : full;
            string cand = line.Length == 0 ? word : line + " " + word;
            if (measure(cand) <= avail) { line = cand; continue; }
            if (line.Length > 0) { rows.Add(line); line = ""; avail = full; }
            else if (rows.Count == 0 && labelW > 0 && measure(word) <= full) { rows.Add(""); avail = full; }   // the label alone on row 1
            string rest = word;
            while (measure(rest) > avail && rest.Length > Step(rest, 0)) {
                int n = Step(rest, 0);
                while (n < rest.Length) {
                    int m = n + Step(rest, n);
                    if (m >= rest.Length || measure(rest.Substring(0, m)) > avail) break;
                    n = m;
                }
                rows.Add(rest.Substring(0, n)); rest = rest.Substring(n); avail = full;
            }
            line = rest;
        }
        rows.Add(line);
        if (rows[0].Length > 0) rows[0] = lead + rows[0];
        return rows;
    }
    // Where the roll is `ms` after it began, in rows from the top: row i is held for max(1.2 s, 60 ms a character), then slides
    // up over 250 ms. It rests on the last row.
    public static float RollPos(System.Collections.Generic.IList<string> rows, double ms) {
        double t = ms;
        for (int i = 0; i < rows.Count - 1; i++) {
            double hold = Math.Max(1200, 60 * rows[i].Length);
            if (t < hold) return i;
            t -= hold;
            if (t < 250) { double u = t / 250; return (float)(i + u * u * (3 - 2 * u)); }
            t -= 250;
        }
        return Math.Max(0, rows.Count - 1);
    }
    // The fixed measure of the tests (pill-text.ts testMeasure): narrow letters 4, wide ones 10, the rest 7, each character once.
    public static int TestMeasure(string s) {
        int w = 0;
        foreach (char c in s) { if (char.IsLowSurrogate(c)) continue; w += "il .,".IndexOf(c) >= 0 ? 4 : ("WMmw".IndexOf(c) >= 0 ? 10 : 7); }
        return w;
    }
    // For the tests: the rows of each case, one case a line ("width<TAB>labelW<TAB>text"), rows joined by a tab.
    public static string TestWrap(string cases) {
        var sb = new System.Text.StringBuilder();
        foreach (string c in cases.Split('\n')) {
            string[] f = c.Split(new char[] { '\t' }, 3);
            if (f.Length < 3) continue;
            sb.Append(string.Join("\t", Wrap(f[2], int.Parse(f[0]), int.Parse(f[1]), TestMeasure).ToArray())).Append('\n');
        }
        return sb.ToString();
    }
}

// A line of the thread under the bar: 12.5 px text in a one-line slot. A line that fits is drawn as is; a line that does not
// fit is wrapped into rows (PillText.Wrap) and rolls up through the slot like a teleprompter (each row held for its reading
// time, then slid up), resting on the last row. An older line is dimmed, and its roll goes on to the end: no line is cut to
// "...", so every word is shown. A "You:" prefix in blue.
public class ThreadLine : Control {
    bool dim = false;
    System.Collections.Generic.List<string> rows;   // null until measured; one entry = the line fits, no roll
    int labelW = 0, lastW = -1, lastH = -1;
    System.Diagnostics.Stopwatch sw = new System.Diagnostics.Stopwatch();
    Timer timer = new Timer();
    public bool Dim {
        get { return dim; }
        set { if (dim != value) { dim = value; Invalidate(); } }   // only the colour: the rows and the roll go on
    }
    public ThreadLine() {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        SetStyle(ControlStyles.Selectable, false);
        timer.Interval = 15;
        timer.Tick += delegate {
            if (rows == null) { timer.Stop(); return; }   // a tick already queued when the line was reset
            Invalidate(); if (RollPos() >= rows.Count - 1) timer.Stop();
        };
    }
    protected override void Dispose(bool disposing) {
        if (disposing) timer.Dispose();
        base.Dispose(disposing);
    }
    // Forget the wrapped rows and the roll: the next paint wraps again and starts from row 1.
    void Reset() { timer.Stop(); rows = null; Invalidate(); }
    protected override void OnTextChanged(EventArgs e) { base.OnTextChanged(e); Reset(); }
    protected override void OnFontChanged(EventArgs e) { base.OnFontChanged(e); Reset(); }
    protected override void OnSizeChanged(EventArgs e) {
        base.OnSizeChanged(e);
        if (Width != lastW || Height != lastH) { lastW = Width; lastH = Height; Reset(); }
    }
    static readonly TextFormatFlags Measure = TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine;
    int W(Graphics g, string s) { return TextRenderer.MeasureText(g, s, Font, new Size(int.MaxValue, Height), Measure).Width; }
    float RollPos() { return PillText.RollPos(rows, sw.ElapsedMilliseconds); }
    protected override void OnPaint(PaintEventArgs e) {
        Graphics g = e.Graphics;
        g.Clear(BackColor);
        Color main = Dim ? Color.FromArgb(124, 135, 155) : Color.FromArgb(241, 245, 255);
        TextFormatFlags f = TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter | TextFormatFlags.Left;
        string t = Text ?? "";
        bool label = t.StartsWith("You:");
        if (label) t = t.Substring(4);
        if (rows == null) {
            labelW = label ? W(g, "You:") : 0;
            if (Width <= 0 || W(g, t) + labelW <= Width) { rows = new System.Collections.Generic.List<string>(); rows.Add(t); }
            else { rows = PillText.Wrap(t, Width, labelW, delegate(string x) { return W(g, x); }); sw.Restart(); timer.Start(); }
        }
        bool one = rows.Count == 1;
        float pos = one ? 0 : RollPos();
        for (int i = 0; i < rows.Count; i++) {
            int y = (int)Math.Round((i - pos) * Height);
            if (y <= -Height || y >= Height) continue;
            // The blue label belongs to row 1 and rolls up with it.
            if (i == 0 && label) TextRenderer.DrawText(g, "You:", Font, new Rectangle(0, y, Math.Min(labelW, Width), Height), Color.FromArgb(137, 182, 255), f | TextFormatFlags.EndEllipsis);
            int x = (i == 0) ? labelW : 0;
            if (x < Width) TextRenderer.DrawText(g, rows[i], Font, new Rectangle(x, y, Width - x, Height), main, one ? f | TextFormatFlags.EndEllipsis : f);
        }
    }
}
'@

# Per-monitor-v2 DPI awareness, before any window exists: the pill is then drawn at the screen's real pixels, sharp on a
# scaled display (a process that is not DPI-aware is stretched as a bitmap). Every size below is in DIP (1/96 inch) and goes
# through Px, which scales it by the dpi of the monitor the pill is on; a move to another monitor draws it again.
[NoActivateBannerForm]::EnableDpiAwareness()

$script:dpi = 96
$script:scale = 1.0
function Px([double]$v) { [int][Math]::Round($v * $script:scale) }
function Rgb([int]$r, [int]$g, [int]$b, [int]$a = 255) { [System.Drawing.Color]::FromArgb($a, $r, $g, $b) }

# The palette: a dark panel, a muted brand line, a near-white text; blue for work, green for the mic, a pink Stop.
$panel     = Rgb 23 28 39
$muted     = Rgb 172 184 205
$ink       = Rgb 241 245 255
$blue      = Rgb 137 182 255
$green     = Rgb 22 183 125
$grey      = Rgb 100 113 134
$pink      = Rgb 255 123 144
$ghost      = Rgb 255 255 255 20     # a button on the panel: white at 8 %, 14 % under the mouse
$ghostHover = Rgb 255 255 255 36
$installed = @((New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name })
$faceReg   = if ($installed -contains 'Segoe UI Variable Text') { 'Segoe UI Variable Text' } else { 'Segoe UI' }
$faceSemi  = if ($installed -contains 'Segoe UI Variable Text Semibold') { 'Segoe UI Variable Text Semibold' } else { 'Segoe UI Semibold' }
# The pill's body text is Semibold, not Regular: the regular weight read too thin on the dark panel (owner 2026-12-17).
$faceText  = $faceSemi
# Fonts in pixels (DIP x scale), never points: text is then the same size whatever the thread's dpi context.
function New-PxFont([string]$face, [double]$px, [System.Drawing.FontStyle]$style = [System.Drawing.FontStyle]::Regular) {
    New-Object System.Drawing.Font($face, [single]($px * $script:scale), $style, [System.Drawing.GraphicsUnit]::Pixel)
}

$script:userPos = $null   # where the user dragged the pill to; it stays there for the life of this process

# The monitor the pill belongs on: where the user dragged it, else the one the foreground window is on (where the agent is
# working; the primary when there is none).
function Get-TargetArea {
    if ($script:userPos) { return [System.Windows.Forms.Screen]::FromPoint($script:userPos).WorkingArea }
    $fg = [NoActivateBannerForm]::GetForegroundWindow()
    if ($fg -ne [IntPtr]::Zero) { return [System.Windows.Forms.Screen]::FromHandle($fg).WorkingArea }
    [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
}
# Re-read the dpi of that monitor; $true when it changed (the caller then sizes everything again).
function Sync-Dpi {
    $wa = Get-TargetArea
    $d = [NoActivateBannerForm]::DpiAt([int]($wa.X + $wa.Width / 2), [int]($wa.Y + $wa.Height / 2))
    if ($d -eq $script:dpi) { return $false }
    $script:dpi = $d
    $script:scale = $d / 96.0
    return $true
}
[void](Sync-Dpi)

$form = New-Object NoActivateBannerForm
$form.FormBorderStyle = 'None'
$form.ShowInTaskbar   = $false
$form.TopMost         = $true
$form.StartPosition   = 'Manual'
$form.BackColor       = $panel
$form.Size            = New-Object System.Drawing.Size((Px 430), (Px 44))

function New-RoundPath([double]$x, [double]$y, [double]$w, [double]$h, [double]$r) {
    $r = [Math]::Max(1, [Math]::Min($r, [Math]::Min($w, $h) / 2))
    $d = $r * 2
    $gp = New-Object System.Drawing.Drawing2D.GraphicsPath
    $gp.AddArc($x, $y, $d, $d, 180, 90)
    $gp.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $gp.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
    $gp.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $gp.CloseFigure()
    return $gp
}

# Top-center of the monitor, 8 DIP below the edge (or where the user dragged it). The smooth rounded edge, the hairline and
# the shadow are the layered backdrop's (class PillBackdrop); the pill keeps a window region inset by 1.5 DIP, so its own
# jagged edge lies over the backdrop's fill of the same colour.
function Get-OnScreen($p, $f) {
    $wa = [System.Windows.Forms.Screen]::FromRectangle((New-Object System.Drawing.Rectangle($p, $f.Size))).WorkingArea
    New-Object System.Drawing.Point([Math]::Max($wa.X, [Math]::Min($p.X, $wa.Right - $f.Width)), [Math]::Max($wa.Y, [Math]::Min($p.Y, $wa.Bottom - $f.Height)))
}
function Set-PillShape($f, [double]$radiusDip) {
    $wa = Get-TargetArea
    $at = New-Object System.Drawing.Point([int]($wa.X + ($wa.Width - $f.Width) / 2), [int]($wa.Y + (Px 8)))
    if ($script:userPos) { $at = Get-OnScreen $script:userPos $f }
    $r = Px $radiusDip
    $f.Radius = $r; $f.PxScale = $script:scale
    if ($f.Location -ne $at) { $f.Location = $at }
    # A new region only for a new size: this runs on every tick of the clock, and cutting the window's shape again each
    # second cost more than everything else the pill does.
    $shape = '{0}x{1}r{2}s{3}' -f $f.Width, $f.Height, $r, $script:dpi
    if ($script:shape -ne $shape) {
        $script:shape = $shape
        $inset = [Math]::Max(1, [int][Math]::Ceiling(1.5 * $script:scale))
        $gp = New-RoundPath $inset $inset ($f.Width - 2 * $inset) ($f.Height - 2 * $inset) ($r - $inset)
        $f.Region = New-Object System.Drawing.Region($gp)
        $gp.Dispose()
        $f.SyncBack()
    }
}
# Dragging: the pill's body (the form and its plain labels, never a button or the reply box) moves it. Done by hand with
# the mouse (a control keeps the mouse until release), so the window is never activated. The backdrop follows (the form's
# LocationChanged moves it).
$script:drag = $null
function Enable-Drag($c) {
    $c.Add_MouseDown({ param($s, $e) if ($e.Button -eq 'Left') { $script:drag = [System.Windows.Forms.Cursor]::Position; $script:dragFrom = $form.Location } })
    $c.Add_MouseMove({
        if ($script:drag) {
            $p = [System.Windows.Forms.Cursor]::Position
            $script:userPos = Get-OnScreen (New-Object System.Drawing.Point(($script:dragFrom.X + $p.X - $script:drag.X), ($script:dragFrom.Y + $p.Y - $script:drag.Y))) $form
            $form.Location = $script:userPos
        }
    })
    $c.Add_MouseUp({ $script:drag = $null })
}

# The window the user was in when they pressed a button - focus goes back
# there after the click (Resume must not leave the desktop with no active window).
$script:userWindow = [IntPtr]::Zero
function Send-Line([string]$line) {
    [Console]::Out.WriteLine($line)
    [Console]::Out.Flush()
    $form.Hide()
    if ($script:userWindow -ne [IntPtr]::Zero -and $script:userWindow -ne $form.Handle -and
        [NoActivateBannerForm]::GetForegroundWindow() -ne $script:userWindow) {
        [void][NoActivateBannerForm]::SetForegroundWindow($script:userWindow)
    }
    $form.Close()
}

# Copy on double-click: $text goes to the clipboard and $ctl (a control whose Text shows it, or $null for the activity text)
# says "Copied" for 1.2 s, then its own text again. SetDataObject retries while another app holds the clipboard, and it never
# activates the pill. The restore checks the control was not disposed (the thread is rebuilt on every LINES) or changed.
function Copy-Text([string]$text, $ctl) {
    $cur = if ($null -eq $ctl) { [string]$script:actText } else { [string]$ctl.Text }
    if ($text.Length -eq 0 -or $cur -ceq 'Copied' -or $cur -ceq "Couldn't copy") { return }
    $msg = 'Copied'
    try { [System.Windows.Forms.Clipboard]::SetDataObject($text, $true, 5, 100) } catch { $msg = "Couldn't copy" }
    $t = New-Object System.Windows.Forms.Timer
    $t.Interval = 1200
    $t.Tag = @{ ctl = $ctl; orig = $cur; msg = $msg }
    if ($null -eq $ctl) { Set-Activity $msg } else { $ctl.Text = $msg }
    $t.Add_Tick({
        param($s, $e)
        $s.Stop(); $s.Dispose()
        $d = $s.Tag
        if ($null -eq $d.ctl) { if ($script:actText -ceq $d.msg) { Set-Activity $d.orig } }
        elseif (-not $d.ctl.IsDisposed -and $d.ctl.Text -ceq $d.msg) { $d.ctl.Text = $d.orig }
    })
    $t.Start()
}

# The name on the pill and the card: "Realtime" in a clawdcursor realtime run (CLAWD_BANNER_BRAND, banner.ts pillBrand).
$brandText = if ($env:CLAWD_BANNER_BRAND) { [string]$env:CLAWD_BANNER_BRAND } else { 'ClawdCursor' }

# -- PAUSED: the user's turn --------------------------------------------------
if ($env:CLAWD_BANNER_MODE -eq 'paused') {
    # The orb, waiting for the user: the library's "listening" state (class Orb).
    $dot = New-Object Orb
    $dot.BackColor = $panel
    $dot.State     = 'listening'

    $title = New-Object System.Windows.Forms.Label
    $sep = ' ' + [char]0x00B7 + ' '   # a middle dot; non-ASCII stays out of the file (PowerShell 5.1 reads it as ANSI)
    $title.Text      = $brandText + $sep + 'waiting for you'
    if ($env:CLAWD_BANNER_APP) { $title.Text += $sep + $env:CLAWD_BANNER_APP }
    $title.UseMnemonic = $false
    $title.ForeColor = $blue
    $title.BackColor = $panel
    $title.AutoSize  = $true

    $msg = New-Object System.Windows.Forms.Label
    $msg.Text        = [string]$env:CLAWD_BANNER_MESSAGE
    $msg.UseMnemonic = $false
    $msg.ForeColor   = $ink
    $msg.BackColor   = $panel
    $msg.AutoSize    = $true

    # Buttons that are not Buttons: a real Button takes focus on click, and this
    # window must never pull focus from the field the user is typing in.
    function New-PillButton([string]$text, [string]$line, $fill, $hoverFill, $textColor) {
        $b = New-Object PillButton
        $b.Text      = $text
        $b.Fill      = $fill
        $b.HoverFill = $hoverFill
        $b.Ink       = $textColor
        $b.BackColor = $panel
        $b.Tag       = $line
        $b.Add_MouseDown({
            # The user's own window - never the pill itself (it is foreground once the user typed an answer).
            $fg = [NoActivateBannerForm]::GetForegroundWindow()
            if ($fg -ne $form.Handle) { $script:userWindow = $fg }
        })
        if ($line) { $b.Add_Click({ param($sender, $e) Send-Click ([string]$sender.Tag) }) }
        return $b
    }
    $blueHover = Rgb 168 202 255
    $dim = $muted

    $choices = New-Object System.Collections.ArrayList
    if ($env:CLAWD_BANNER_CHOICES) {
        try { foreach ($c in ($env:CLAWD_BANNER_CHOICES | ConvertFrom-Json)) { if (($c -is [string]) -and $c.Length -gt 0 -and $choices.Count -lt 6) { [void]$choices.Add($c) } } } catch { }
    }
    $inputCfg = $null
    if ($env:CLAWD_BANNER_INPUT) {
        try { $inputCfg = $env:CLAWD_BANNER_INPUT | ConvertFrom-Json } catch { $inputCfg = $null }
    }
    $hasInput = $inputCfg -is [System.Management.Automation.PSCustomObject]
    $multi    = $hasInput -and ($inputCfg.multiline -eq $true)
    $extra    = New-Object System.Collections.ArrayList   # card controls, added to the form below
    $choiceButtons = New-Object System.Collections.ArrayList
    for ($i = 0; $i -lt $choices.Count; $i++) {
        $cb = New-PillButton ([string]$choices[$i]) ('BANNER_CHOICE ' + $i) $ghost $ghostHover $ink
        $cb.LeftAlign = $true
        [void]$extra.Add($cb); [void]$choiceButtons.Add($cb)
    }

    # The text box. With `input` it is on the card from the start (a click into it takes the keyboard); without, it is
    # "Something else": the buttons give way to the box + Send. Sent as BANNER_REPLY <base64 UTF-8> (one line, whatever
    # was typed).
    $reply = New-Object System.Windows.Forms.TextBox
    $reply.BackColor   = Rgb 33 40 54
    $reply.ForeColor   = $ink
    $reply.BorderStyle = 'FixedSingle'
    $reply.Visible     = $false
    $send = New-PillButton 'Send' '' $blue $blueHover $panel
    $send.Visible = $false
    $hint = $null; $warn = $null
    if ($hasInput) {
        $ph = [string]$inputCfg.placeholder
        if ($ph) {
            $hint = New-Object System.Windows.Forms.Label
            $hint.Text = $ph; $hint.UseMnemonic = $false
            $hint.ForeColor = $dim
            $hint.BackColor = $panel
            $hint.AutoSize = $false; $hint.AutoEllipsis = $true
            [void]$extra.Add($hint)
        }
        if ($multi) { $reply.Multiline = $true; $reply.AcceptsReturn = $true; $reply.ScrollBars = 'Vertical' }
        $reply.Visible  = $true
        $send.Visible   = $true
        $warn = New-Object System.Windows.Forms.Label
        $warn.Text = 'Don''t type passwords here'
        $warn.ForeColor = $dim
        $warn.BackColor = $panel
        $warn.AutoSize = $false
        [void]$extra.Add($warn)
    }

    # The row: "Something else..." on the left; End task and Resume on the right (Resume is the main button unless
    # the choices are the answer).
    if ($choices.Count -gt 0) { $yes = New-PillButton 'Resume' 'BANNER_RESUME' $ghost $ghostHover $ink }
    else { $yes = New-PillButton 'Resume' 'BANNER_RESUME' $blue $blueHover $panel }
    $no  = New-PillButton 'End task' 'BANNER_END' (Rgb 255 123 144 33) (Rgb 255 123 144 56) $pink
    if ($hasInput) {
        $other = $null   # the box is already there
    } else {
        $other = New-PillButton ('Something else' + [char]0x2026) '' $ghost $ghostHover $blue
    }

    function Send-Reply {
        $t = $reply.Text.Trim()
        if ($t.Length -eq 0) { return }
        Send-Line ('BANNER_REPLY ' + [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($t)))
    }
    # Resume or a choice with text in the box sends the text too, never drops it: Resume -> the text, a choice -> "<choice>: <text>"
    # (BANNER_REPLY, as Send does). End task stays End task.
    function Send-Click([string]$line) {
        $t = $reply.Text.Trim()
        if ($t.Length -gt 0 -and $line -eq 'BANNER_RESUME') { Send-Line ('BANNER_REPLY ' + [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($t))); return }
        if ($t.Length -gt 0 -and $line -match '^BANNER_CHOICE (\d+)$') {
            $t = [string]$choices[[int]$Matches[1]] + ': ' + $t
            Send-Line ('BANNER_REPLY ' + [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($t)))
            return
        }
        Send-Line $line
    }
    function Show-ReplyBox([bool]$on) {
        foreach ($b in @($yes, $other, $no)) { if ($b) { $b.Visible = -not $on } }
        $reply.Visible = $on; $send.Visible = $on
        if ($on) { $form.TakeKeyboard(); [void]$reply.Focus() }
        elseif ($script:userWindow -ne [IntPtr]::Zero) { [void][NoActivateBannerForm]::SetForegroundWindow($script:userWindow) }
    }
    if ($other) { $other.Add_Click({ Show-ReplyBox $true }) }
    $send.Add_Click({ Send-Reply })
    if ($hasInput) {
        # The pill never takes the keyboard on its own: only the user's click into the box does.
        $reply.Add_MouseDown({
            $fg = [NoActivateBannerForm]::GetForegroundWindow()
            if ($fg -ne $form.Handle) { $script:userWindow = $fg }
            if (-not $form.AllowActivate) { $form.TakeKeyboard() }
            [void]$reply.Focus()
        })
    }
    $reply.Add_KeyDown({
        param($s, $e)
        if ($e.KeyCode -eq 'Return') {
            # A longer answer: Enter adds a line, Ctrl+Enter (or Send) sends.
            if (-not $multi -or $e.Control) { $e.SuppressKeyPress = $true; Send-Reply }
        }
        elseif ($e.KeyCode -eq 'Escape') {
            $e.SuppressKeyPress = $true
            if ($hasInput) {
                # The box stays (with what was typed); the keyboard goes back to the user's window.
                if ($script:userWindow -ne [IntPtr]::Zero) { [void][NoActivateBannerForm]::SetForegroundWindow($script:userWindow) }
            } else { $reply.Text = ''; Show-ReplyBox $false }
        }
    })

    # Every size and place, from the current scale: at the start, and again when the monitor's scale changes.
    function Update-CardLayout {
        $pad = Px 18
        $w = Px 460
        $inner = $w - 2 * $pad
        $dot.Size = New-Object System.Drawing.Size((Px 44), (Px 44)); $dot.Px = Px 30
        $dot.Location = New-Object System.Drawing.Point((Px 6), 0)
        $title.Font = New-PxFont $faceSemi 12.5
        $title.Location = New-Object System.Drawing.Point((Px 52), ((Px 22) - [int]($title.PreferredHeight / 2)))
        $msg.Font = New-PxFont $faceText 13.5
        $msg.MaximumSize = New-Object System.Drawing.Size($inner, 0)
        $msg.Location = New-Object System.Drawing.Point($pad, (Px 46))
        $msgH = $msg.GetPreferredSize((New-Object System.Drawing.Size($inner, 0))).Height
        $y = (Px 46) + $msgH + (Px 14)
        foreach ($cb in $choiceButtons) {
            $cb.Font = New-PxFont $faceText 13; $cb.PadX = Px 12; $cb.Corner = Px 10
            $cb.Size = New-Object System.Drawing.Size($inner, (Px 34))
            $cb.Location = New-Object System.Drawing.Point($pad, $y)
            $y += Px 40
        }
        if ($choices.Count -gt 0) { $y += Px 6 }
        $reply.Font = New-PxFont $faceText 13
        $send.Font = New-PxFont $faceSemi 13; $send.Corner = Px 9
        $send.Size = New-Object System.Drawing.Size((Px 76), (Px 30))
        if ($hasInput) {
            if ($hint) {
                $hint.Font = New-PxFont $faceText 12
                $hint.Size = New-Object System.Drawing.Size($inner, (Px 16))
                $hint.Location = New-Object System.Drawing.Point($pad, $y)
                $y += Px 20
            }
            $boxH = Px 26
            if ($multi) { $boxH = Px 66 }
            $reply.Location = New-Object System.Drawing.Point($pad, $y)
            $reply.Size     = New-Object System.Drawing.Size(($inner - (Px 84)), $boxH)
            $send.Location  = New-Object System.Drawing.Point(($w - $pad - (Px 76)), $y)
            # A one-line box is as tall as its font makes it: Send is as tall as the box, in line with it.
            $send.Size      = New-Object System.Drawing.Size((Px 76), $(if ($multi) { Px 30 } else { $reply.Height }))
            $y += [Math]::Max($reply.Height, (Px 30)) + (Px 2)
            $warn.Font = New-PxFont $faceText 12
            $warn.Size = New-Object System.Drawing.Size($inner, (Px 16))
            $warn.Location = New-Object System.Drawing.Point($pad, $y)
            $y += Px 26
        }
        $btnY = $y
        foreach ($b in @($yes, $no)) { $b.Font = New-PxFont $faceSemi 13; $b.Corner = Px 9 }
        $yes.Size = New-Object System.Drawing.Size((Px 96), (Px 30))
        $yes.Location = New-Object System.Drawing.Point(($w - $pad - (Px 96)), $btnY)
        $no.Size = New-Object System.Drawing.Size((Px 96), (Px 30))
        $no.Location = New-Object System.Drawing.Point(($w - $pad - (Px 96) - (Px 8) - (Px 96)), $btnY)
        if ($other) {
            $other.Font = New-PxFont $faceSemi 13; $other.Corner = Px 9
            $other.Size = New-Object System.Drawing.Size((Px 132), (Px 30))
            $other.Location = New-Object System.Drawing.Point($pad, $btnY)
            $reply.Size     = New-Object System.Drawing.Size(($inner - (Px 84)), (Px 26))
            $reply.Location = New-Object System.Drawing.Point($pad, [int]($btnY + ((Px 30) - $reply.Height) / 2))
            $send.Location  = New-Object System.Drawing.Point(($w - $pad - (Px 76)), $btnY)
        }
        $form.Size = New-Object System.Drawing.Size($w, ($btnY + (Px 30) + (Px 16)))
        Set-PillShape $form 22
    }
    foreach ($ctl in @($dot, $title, $msg) + @($extra) + @($yes, $other, $no, $reply, $send)) { if ($ctl) { $form.Controls.Add($ctl) } }
    Update-CardLayout
    $form.add_PillDpiChanged([Action[int]]{ param($d) if (Sync-Dpi) { Update-CardLayout } })

    $timer = New-Object System.Windows.Forms.Timer
    $timer.Interval = 900
    $timer.Add_Tick({ $form.KeepOnTop() })   # the orb moves by itself
    $timer.Start()

    # A short system sound when the prompt appears, so a user who isn't looking
    # hears it's their turn (#237). CLAWD_PAUSE_SOUND=0 turns it off.
    if ($env:CLAWD_PAUSE_SOUND -ne '0') {
        $form.Add_Shown({ try { [System.Media.SystemSounds]::Asterisk.Play() } catch { } })
    }

    foreach ($c in @($form, $dot, $title, $msg)) { Enable-Drag $c }
    $msg.Add_MouseDoubleClick({ param($s, $e) if ($e.Button -eq 'Left') { Copy-Text ([string]$s.Text) $s } })
    # "DRAFT <base64>" (clawdcursor realtime): what the person has said so far in answer, shown in the card's own text box,
    # where they can read it, change it or send it. Never over what they typed themselves, and the box does not take the
    # keyboard for it.
    $script:draft = ''
    $form.add_DraftChanged([Action[string]]{
        param($t)
        if (-not $hasInput) { return }
        if ($reply.Text.Length -gt 0 -and $reply.Text -cne $script:draft) { return }
        $script:draft = [string]$t
        $reply.Text = $script:draft
        $reply.SelectionStart = $reply.TextLength
        $reply.ScrollToCaret()
    })
    # "NOTE <base64>" (clawdcursor realtime): its question about what it heard ("Was that a yes?"), where the title is.
    $titleText = $title.Text
    $form.add_NoteChanged([Action[string]]{ param($t) $title.Text = if ($t) { [string]$t } else { $titleText } })
    $form.Add_Shown({ $form.StartStdinCommands() })
    [System.Windows.Forms.Application]::Run($form)
    exit 0
}

# -- RUNNING: desktop control in progress -------------------------------------
# (orb) [dot] ClawdCursor / Typing in Edge   0:42  (Pause) (Stop)
$dormantText = "Dormant $([char]0x00B7) say 'hey realtime'"

function New-PillLabel([string]$text, $color) {
    $l = New-Object System.Windows.Forms.Label
    $l.Text = $text; $l.UseMnemonic = $false
    $l.ForeColor = $color
    # The pill's own colour, not Transparent: a transparent label repaints the whole pill under it each time its text
    # changes - the clock, every second (#414).
    $l.BackColor = $panel
    $l.AutoSize = $true
    return $l
}
$dot = New-Object Orb
$dot.BackColor = $panel
$status = New-Object StatusDot
$status.BackColor = $panel
$status.Dot = $blue
$brand    = New-PillLabel $brandText $muted
$activity = New-PillLabel 'Working' $ink
$elapsed  = New-PillLabel '0:00' $muted
# The pill keeps one small size (owner, 2026-11-19: never growing with its text, and "small like it was before"). The
# activity shows through a window as wide as "running in background"; text that does not fit runs through it like an
# LED marquee sign, round and round. The clock has room for 99:59.
$track = New-Object System.Windows.Forms.Panel
$track.BackColor = $panel
$track.Controls.Add($activity)
$script:loop = 0                                     # px from one copy of the text to the next; 0: it fits and stands still
$script:still = [Diagnostics.Stopwatch]::StartNew()  # a new text stands still a moment before it runs
$script:actText = if ($env:CLAWD_BANNER_ACTIVITY) { [string]$env:CLAWD_BANNER_ACTIVITY } else { 'Working' }
$marquee = New-Object System.Windows.Forms.Timer
$marquee.Interval = 30
function Set-Activity([string]$t) {
    $script:actText = $t
    $one = [System.Windows.Forms.TextRenderer]::MeasureText($t, $activity.Font).Width
    if ($one -le $track.Width) { $script:loop = 0; $activity.Text = $t }
    else {
        $two = $t + '      ' + $t
        $script:loop = [System.Windows.Forms.TextRenderer]::MeasureText($two, $activity.Font).Width - $one
        $activity.Text = $two
    }
    $activity.Location = New-Object System.Drawing.Point(0, 0)
    $script:still.Restart()
    # The marquee's timer runs only while a text runs: a script tick thirty times a second is CPU for nothing.
    if ($script:loop -gt 0) { $marquee.Start() } else { $marquee.Stop() }
}
$marquee.Add_Tick({
    if ($script:loop -le 0 -or $script:still.ElapsedMilliseconds -lt 1200) { return }
    $x = $activity.Left - 1
    if ($x -le -$script:loop) { $x += $script:loop }
    $activity.Left = $x
})
$elapsed.AutoSize = $false
$elapsed.TextAlign = 'MiddleRight'

# Stop: a click stops (as a double-click anywhere does). A round button that is not a Button (a Button takes focus on click);
# its icon is drawn, not a font glyph.
$stop = New-Object PillButton
$stop.Text = 'Stop'; $stop.Glyph = 'stop'; $stop.BackColor = $panel
$stop.Ink = $pink; $stop.Fill = Rgb 255 123 144 33; $stop.HoverFill = Rgb 255 123 144 56

# Pause: the agent waits, background work included, until Resume here (owner, 2026-11-18). The parent decides: it answers
# "HELD ON" and the button becomes Resume. Only a line on stdout: the pill stays.
$hold = New-Object PillButton
$hold.Text = 'Pause'; $hold.Glyph = 'pause'; $hold.BackColor = $panel
$hold.Ink = $ink; $hold.Fill = $ghost; $hold.HoverFill = $ghostHover
$hold.Tag       = 'BANNER_PAUSE'
$hold.Add_Click({ [Console]::Out.WriteLine([string]$hold.Tag); [Console]::Out.Flush() })

# Play: shown only while the mic is dormant or idle (realtime), in the slot Pause uses; it asks the session to listen now,
# the same as saying the wake word. It writes LISTEN and nothing else.
$listen = New-Object PillButton
$listen.Text = 'Listen'; $listen.Glyph = 'play'; $listen.BackColor = $panel
$listen.Ink = $blue; $listen.Fill = Rgb 137 182 255 51; $listen.HoverFill = Rgb 137 182 255 77
$listen.Visible = $false
$listen.Add_Click({ [Console]::Out.WriteLine('LISTEN'); [Console]::Out.Flush() })

# clawdcursor realtime (MIC / LEVEL / LINES on stdin): the orb is the mic's state, a text for each state, and the thread of
# the last lines under the bar. Until the first MIC line ($script:mic is null) the pill is the plain running one: the orb at work.
$script:mic = $null
$script:workText = $script:actText
$script:threadRows = @()
$hair = New-Object System.Windows.Forms.Panel      # the 1 px line between the bar and the thread
$hair.BackColor = Rgb 41 46 57
$hair.Visible = $false
foreach ($c in @($dot, $status, $brand, $track, $elapsed, $hold, $listen, $stop, $hair)) { $form.Controls.Add($c) }

# The right-click menu: the session sends what it says ("MENU <json>", protocol: title, state, kind ok|busy|warn, items), the
# pill draws it (class PillMenu) and answers a choice with "CHOOSE <id>" on stdout. Until a MENU line arrives it shows only
# its header ("Starting...").
$menu = New-Object PillMenu
$menu.Face = $faceText; $menu.FaceSemi = $faceSemi
function Limit-Text($v, [int]$max) { $t = ([string]$v) -replace '[\r\n]+', ' '; if ($t.Length -gt $max) { $t.Substring(0, $max) } else { $t } }
function New-MenuRow($it, [bool]$child) {
    if ($it.line -eq $true) { if ($child) { return $null }; $r = New-Object MenuRow; $r.Line = $true; return $r }
    $id = [string]$it.id
    if ($id -cnotmatch '^[a-z0-9:._-]{1,80}$' -or -not $it.label) { return $null }
    $r = New-Object MenuRow
    $r.Id = $id; $r.Label = Limit-Text $it.label 60; $r.Hint = if ($it.hint) { Limit-Text $it.hint 30 } else { '' }
    $r.Checked = ($it.checked -eq $true); $r.Disabled = ($it.disabled -eq $true); $r.Fix = ($it.fix -eq $true); $r.Child = $child
    return $r
}
# The rows, flat: a parent is followed by its children (one level); trouble with its fix (fix: true) comes first.
function ConvertTo-MenuRows($items) {
    $fixed = New-Object 'System.Collections.Generic.List[MenuRow]'
    $rest = New-Object 'System.Collections.Generic.List[MenuRow]'
    foreach ($it in @($items)) {
        $r = New-MenuRow $it $false
        if (-not $r) { continue }
        $group = @($r)
        if (-not $r.Line -and $it.children) {
            foreach ($c in @($it.children)) { $cr = New-MenuRow $c $true; if ($cr) { $group += $cr } }
            if ($group.Count -gt 1) { $r.Kids = $true }
        }
        foreach ($g in $group) { if ($r.Fix) { $fixed.Add($g) } else { $rest.Add($g) } }
    }
    $fixed.AddRange($rest)
    Write-Output $fixed -NoEnumerate
}
function Set-Menu([string]$json) {
    try { $m = $json | ConvertFrom-Json } catch { return }
    if (-not $m) { return }
    $kind = if (@('ok', 'busy', 'warn') -contains [string]$m.kind) { [string]$m.kind } else { 'busy' }
    $menu.SetData((Limit-Text $(if ($m.title) { $m.title } else { 'clawdcursor realtime' }) 40), (Limit-Text $m.state 80), $kind, (ConvertTo-MenuRows $m.items))
}
function Show-Menu {
    if ($null -eq $script:mic) { return }   # the menu is realtime-only: an ordinary pill has none (Open takes the foreground)
    if ($menu.IsOpen) { $menu.CloseMenu(); return }
    $menu.Open($form.Bounds, [System.Windows.Forms.Screen]::FromRectangle($form.Bounds).WorkingArea, $script:scale)
}
# Right-click anywhere on the pill opens it (again closes it); a left click on the pill closes it (the pill never takes
# focus, so the menu would not notice the click as a deactivation).
function Enable-Menu($c) {
    $c.Add_MouseUp({ param($s, $e) if ($e.Button -eq 'Right') { Show-Menu } })
    $c.Add_MouseDown({ param($s, $e) if ($e.Button -eq 'Left' -and $menu.IsOpen) { $menu.CloseMenu() } })
}

# Every size that is a pixel count, from the current scale: at the start, and again when the monitor's scale changes.
function Apply-Scale {
    if ($menu -and $menu.IsOpen) { $menu.CloseMenu() }   # drawn at the old scale
    $brand.Font    = New-PxFont $faceText 10.5
    $activity.Font = New-PxFont $faceReg 13.5 ([System.Drawing.FontStyle]::Bold)   # the status line is the heaviest text
    $elapsed.Font  = New-PxFont $faceText 12
    $dot.Size = New-Object System.Drawing.Size((Px 44), (Px 44)); $dot.Px = Px 30
    $status.Size = New-Object System.Drawing.Size((Px 6), (Px 6))
    $hold.Size = New-Object System.Drawing.Size((Px 28), (Px 28))
    $listen.Size = $hold.Size
    $stop.Size = New-Object System.Drawing.Size((Px 28), (Px 28))
    $script:trackDefault = [System.Windows.Forms.TextRenderer]::MeasureText('running in background', $activity.Font).Width
    $script:trackDormant = [System.Windows.Forms.TextRenderer]::MeasureText($dormantText, $activity.Font).Width
    $track.Size = New-Object System.Drawing.Size($(if ($script:mic -eq 'dormant') { $script:trackDormant } else { $script:trackDefault }), $activity.PreferredHeight)
    $elapsed.Size = New-Object System.Drawing.Size(([System.Windows.Forms.TextRenderer]::MeasureText('99:59', $elapsed.Font).Width), $elapsed.PreferredHeight)
    foreach ($r in $script:threadRows) { $r.Font = New-PxFont $faceText 12.5; $r.Height = Px 20 }
    Set-Activity $script:actText
}
Apply-Scale

function Update-Layout {
    if (Sync-Dpi) { Apply-Scale }
    $busy = ($null -eq $script:mic) -or ($script:mic -eq 'working')   # the clock and Pause belong to work in progress
    $elapsed.Visible = $busy; $hold.Visible = $busy
    $canListen = ($script:mic -eq 'dormant') -or ($script:mic -eq 'idle')
    $listen.Visible = $canListen
    $h = Px 44
    $blank = ($script:actText -eq '')                                # idle: the brand line stands alone, centred
    $dot.Location = New-Object System.Drawing.Point(0, 0)
    $x = Px 46
    $bh = $brand.PreferredHeight
    $blockH = $bh + $(if ($blank) { 0 } else { $track.Height + (Px 1) })
    $top = [int](($h - $blockH) / 2)
    $status.Location = New-Object System.Drawing.Point($x, ($top + [int](($bh - $status.Height) / 2)))
    $brand.Location = New-Object System.Drawing.Point(($x + $status.Width + (Px 5)), $top)
    $track.Visible = -not $blank
    $track.Location = New-Object System.Drawing.Point($x, ($top + $bh + (Px 1)))
    $colW = $status.Width + (Px 5) + $brand.PreferredWidth
    if (-not $blank) { $colW = [Math]::Max($colW, $track.Width) }
    $x += $colW + (Px 14)
    if ($busy) {
        $elapsed.Location = New-Object System.Drawing.Point($x, [int](($h - $elapsed.Height) / 2))
        $x += $elapsed.Width + (Px 8)
    }
    $holdX = $x
    if ($busy -or $canListen) { $x += $hold.Width + (Px 6) }
    $stopX = $x
    $x += $stop.Width + (Px 8)                                       # the same 8 DIP from the edge as from the top: round and level with the cap
    # The thread needs room: the pill is then as wide as 340 DIP, with Pause and Stop at its right edge.
    $rows = $script:threadRows.Count
    if ($rows -gt 0 -and $x -lt (Px 340)) { $shift = (Px 340) - $x; $holdX += $shift; $stopX += $shift; $x = Px 340 }
    $btnY = [int](($h - $stop.Height) / 2)
    $hold.Location = New-Object System.Drawing.Point($holdX, $btnY)
    $listen.Location = $hold.Location
    $stop.Location = New-Object System.Drawing.Point($stopX, $btnY)
    $hairH = [Math]::Max(1, [int][Math]::Round($script:scale))
    $hair.Visible = $rows -gt 0
    $hair.SetBounds((Px 14), $h, ($x - 2 * (Px 14)), $hairH)
    $rowH = Px 20
    for ($i = 0; $i -lt $rows; $i++) {
        $r = $script:threadRows[$i]
        $r.Location = New-Object System.Drawing.Point((Px 18), ($h + $hairH + (Px 8) + $i * $rowH))
        $r.Width = $x - 2 * (Px 18)
    }
    $total = if ($rows -gt 0) { $h + $hairH + (Px 8) + $rows * $rowH + (Px 10) } else { $h }
    if ($form.Width -ne $x -or $form.Height -ne $total) { $form.Size = New-Object System.Drawing.Size($x, $total) }
    # Every time, not only on a new width: the work may have moved to another monitor.
    Set-PillShape $form 22
}
Update-Layout

# What the pill says in each state (owner: the activity text is blank when idle) - and what its orb and dot show.
function Set-MicState([string]$state) {
    if (@('idle', 'listening', 'transcribing', 'working', 'dormant') -notcontains $state) { return }
    $script:mic = $state
    $track.Width = if ($state -eq 'dormant') { $script:trackDormant } else { $script:trackDefault }
    $dot.Alpha = 1; $dot.Glow = ($state -eq 'listening')
    switch ($state) {
        'idle'         { $dot.State = 'breathing'; $status.Dot = $grey;  Set-Activity '' }
        'listening'    { $dot.State = 'listening'; $status.Dot = $green; Set-Activity 'Listening' }
        'transcribing' { $dot.State = 'searching'; $status.Dot = $blue;  Set-Activity ('Transcribing' + [char]0x2026) }
        'dormant'      { $dot.State = 'breathing'; $dot.Alpha = 0.45; $status.Dot = $grey; Set-Activity $dormantText }
        'working'      { $dot.State = 'working';   $status.Dot = $blue;  Set-Activity $script:workText; $clock.Restart() }
    }
    Update-Layout
}
function Set-Thread($json) {
    $items = @()
    try { $items = @($json | ConvertFrom-Json) } catch { }
    # A line whose text is unchanged keeps its row, so a resend does not restart a roll in progress.
    $old = @($script:threadRows)
    $new = @()
    foreach ($it in ($items | Select-Object -Last 3)) {
        if (-not $it -or -not $it.t) { continue }
        $txt = [string]$it.t
        $l = $old | Where-Object { $_.Text -ceq $txt } | Select-Object -First 1
        if ($l) {
            $old = @($old | Where-Object { $_ -ne $l })
            $l.Dim = [bool]$it.d
        } else {
            $l = New-Object ThreadLine
            $l.Text = $txt
            $l.Dim = [bool]$it.d
            $l.BackColor = $panel
            $l.Font = New-PxFont $faceText 12.5
            $l.Height = Px 20
            $l.Add_MouseDoubleClick({
                param($s, $e)
                if ($e.Button -ne 'Left') { return }
                $t = [string]$s.Text
                if ($t.StartsWith('You:')) { $t = $t.Substring(4).TrimStart() }   # the blue label is drawn, not part of the line
                Copy-Text $t $s
            })
            $form.Controls.Add($l)
            Enable-Drag $l
            Enable-Menu $l
        }
        $new += $l
    }
    foreach ($r in $old) { $form.Controls.Remove($r); $r.Dispose() }
    $script:threadRows = $new
    Update-Layout
}

$form.add_ActivityChanged([Action[string]]{
    param($t)
    # Realtime: the agent's activity text shows only while it works; in the other states the pill says what it is doing itself.
    $script:workText = $t
    if ($null -eq $script:mic -or $script:mic -eq 'working') { Set-Activity $t; Update-Layout }
})
$form.add_MicChanged([Action[string]]{ param($s) Set-MicState $s })
$form.add_LevelChanged([Action[double]]{ param($v) $dot.Level = $v })
$form.add_LinesChanged([Action[string]]{ param($j) Set-Thread $j })
$form.add_MenuChanged([Action[string]]{ param($j) Set-Menu $j })
# Test-only commands (MENUOPEN, MENUPICK, TESTLISTEN, TESTPROBE): the stdin reader passes them on only under CLAWD_BANNER_TEST=1.
$form.add_MenuCommand([Action[string]]{
    param($c)
    if ($c -eq 'MENUOPEN') { if (-not $menu.IsOpen) { Show-Menu } }
    elseif ($c -eq 'TESTLISTEN') { $listen.PerformClickTest() }
    elseif ($c -eq 'TESTPROBE') { [Console]::Out.WriteLine('PROBE listen=' + $listen.Visible + ' hold=' + $hold.Visible + ' brand=' + $brand.Text); [Console]::Out.Flush() }
    elseif ($c.StartsWith('MENUPICK ')) { [void]$menu.Pick($c.Substring(9).Trim()) }
})
$menu.add_Chosen([Action[string]]{ param($id) [Console]::Out.WriteLine('CHOOSE ' + $id); [Console]::Out.Flush() })
$form.add_OrbChanged([Action[string]]{ param($s) $dot.State = $s })
$form.add_PillDpiChanged([Action[int]]{ param($d) Update-Layout })
$form.add_HeldChanged([Action[bool]]{
    param($on)
    if ($on) { $hold.Text = 'Resume'; $hold.Tag = 'BANNER_RESUME'; $hold.Glyph = 'play';  $hold.Ink = $blue; $hold.Fill = Rgb 137 182 255 51; $hold.HoverFill = Rgb 137 182 255 77 }
    else     { $hold.Text = 'Pause';  $hold.Tag = 'BANNER_PAUSE';  $hold.Glyph = 'pause'; $hold.Ink = $ink;  $hold.Fill = $ghost;               $hold.HoverFill = $ghostHover }
})

# The clock counts from when the pill appeared (the orb moves by itself).
$script:ticks = 0
$clock = [System.Diagnostics.Stopwatch]::StartNew()
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 700
$timer.Add_Tick({
    $s = [int]$clock.Elapsed.TotalSeconds
    $t = '{0}:{1:00}' -f [int][Math]::Floor($s / 60), ($s % 60)
    # The clock's width is fixed: only its text changes. The layout (the monitor the work is on) is looked at about every third
    # second - Update-Layout is script, and a second-by-second run of it was most of the pill's CPU.
    if ($elapsed.Text -ne $t) { $elapsed.Text = $t; $script:ticks++; if ($script:ticks % 3 -eq 0) { Update-Layout } }
    $form.KeepOnTop()
})
$timer.Start()

# Realtime (the first MIC line came): Stop only writes the line and the pill stays up, and a double-click is never a stop -
# it copies the activity text (anywhere else it does nothing). Otherwise both stop and close the pill: the kill switch.
$stopHandler = {
    param($s, $e)
    if ($e -isnot [System.Windows.Forms.MouseEventArgs] -or $e.Button -eq 'Left') {
        if ($null -ne $script:mic) { [Console]::Out.WriteLine('BANNER_STOP'); [Console]::Out.Flush() }
        else { Send-Line 'BANNER_STOP' }
    }
}
$doubleClickHandler = {
    param($s, $e)
    if ($e.Button -ne 'Left') { return }
    if ($null -eq $script:mic) { Send-Line 'BANNER_STOP'; return }
    if ($s -eq $track -or $s -eq $activity) { Copy-Text ([string]$script:actText) $null }
}
$stop.Add_Click($stopHandler)
$form.Add_MouseDoubleClick($doubleClickHandler)
foreach ($c in @($dot, $status, $brand, $track, $activity, $elapsed)) { $c.Add_MouseDoubleClick($doubleClickHandler) }

foreach ($c in @($form, $dot, $status, $brand, $track, $activity, $elapsed, $hair)) { Enable-Drag $c }
foreach ($c in @($form, $dot, $status, $brand, $track, $activity, $elapsed, $hair, $hold, $listen, $stop)) { Enable-Menu $c }
$form.Add_Shown({ $form.StartStdinCommands() })
[System.Windows.Forms.Application]::Run($form)

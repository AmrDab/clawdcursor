# banner.ps1 — "ClawdCursor — desktop control in progress" indicator.
#
# A small, always-on-top, borderless pill at the top-center of the monitor the
# agent is working on: a small dotted orb, what the agent is doing ("Typing in Edge"), the
# time since it appeared, and a Stop button. Shown by the daemon while an
# agent is actively driving the desktop, so a human at the machine ALWAYS
# knows automation is live (transparency requirement — same spirit as the
# labeled agent browser window).
#
# Interaction contract with the parent (src/core/banner.ts):
#   - Parent spawns:  powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File banner.ps1
#   - Stop, or a DOUBLE-CLICK anywhere on the banner → prints "BANNER_STOP" on
#     stdout and exits; the parent stops control (src/core/control.ts stopControl)
#     until the user gives it back.
#   - Parent kills this process to hide the banner.
#   - stdin: "HIDE <ms>" steps aside for an agent's click; "ACTIVITY <text>" replaces
#     the activity text (the first one comes in CLAWD_BANNER_ACTIVITY); "HELD ON" / "HELD OFF"
#     swaps the Pause button for Resume and back; "ORB working|paused" sets the orb's state (class Orb).
#     "MIC idle|listening|transcribing|working|dormant" (clawdcursor realtime) sets what the pill shows: a mic in place of the
#     orb with "LEVEL <0..1>" bars while it listens, "LINES <json [{t,d}]>" the thread under the pill (class MicIcon).
#   - Pause → prints "BANNER_PAUSE": the parent holds every act of the agent's until
#     Resume → "BANNER_RESUME" (src/core/control.ts). The pill stays up either way.
#   - PAUSED mode (env CLAWD_BANNER_MODE=paused, set by src/core/pause-gate.ts
#     via banner.ts): the agent handed the desktop to the user. A card with a blue
#     outline, "Waiting for you" (· the app from CLAWD_BANNER_APP), the
#     instruction from CLAWD_BANNER_MESSAGE, and three buttons: Resume
#     (BANNER_RESUME) / Something else / End task (BANNER_END). The click prints
#     that line on stdout and exits. "Something else" opens a text box (the pill
#     takes the keyboard only then, on the user's click); Enter / Send prints
#     BANNER_REPLY <base64 of the UTF-8 text> and exits. No double-click stop here. A short system sound plays
#     when it appears (off with CLAWD_PAUSE_SOUND=0).
#     The card: CLAWD_BANNER_CHOICES (JSON array of 2-6 strings) adds one button per option, printing
#     BANNER_CHOICE <index> (only the index; the parent maps it to the text). CLAWD_BANNER_INPUT (JSON
#     {placeholder, multiline}) puts a text box on the card (Send / Enter sends as BANNER_REPLY, "Something else"
#     is then not needed). Both unset = the plain prompt above.
#
# CRITICAL: the window must NEVER steal focus — it appears WHILE the agent is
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
    // Another topmost window (or one shown later) can cover the pill: when any visible window is above it, put it back on
    // top - never activating it (SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE), so focus and the reply box are untouched.
    public void KeepOnTop() {
        if (!IsHandleCreated || !Visible) return;
        for (IntPtr w = GetWindow(Handle, 3); w != IntPtr.Zero; w = GetWindow(w, 3)) {   // GW_HWNDPREV
            if (IsWindowVisible(w)) { SetWindowPos(Handle, (IntPtr)(-1), 0, 0, 0, 0, 0x13); return; }   // HWND_TOPMOST
        }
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
    // A click must not activate the pill either: answer WM_MOUSEACTIVATE with
    // MA_NOACTIVATE (the click is still delivered).
    protected override void WndProc(ref Message m) {
        if (m.Msg == 0x0021 && !AllowActivate) { m.Result = (IntPtr)3; return; } // WM_MOUSEACTIVATE -> MA_NOACTIVATE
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
    System.Windows.Forms.Timer reshow;
    public void StartStdinCommands() {
        var t = new System.Threading.Thread(() => {
            try {
                string line;
                // UTF-8, never the console's code page: "·" and "—" in an ACTIVITY line came out as box-drawing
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
    // Never take focus when shown…
    protected override bool ShowWithoutActivation { get { return true; } }
    // …or when clicked. WS_EX_NOACTIVATE (0x08000000) + WS_EX_TOPMOST (0x8).
    protected override CreateParams CreateParams {
        get {
            CreateParams p = base.CreateParams;
            p.ExStyle |= 0x08000000; // WS_EX_NOACTIVATE
            p.ExStyle |= 0x00000008; // WS_EX_TOPMOST
            return p;
        }
    }
}

// The orb's geometry: a port of Thinking Orbs by Jakub Antalik (libraries.dev, github.com/Jakubantalik/Libraries.dev,
// packages/thinking-orbs, MIT License, Copyright (c) 2026 Jakub Antalik; notice in scripts/THIRD_PARTY_NOTICES.md and at
// the top of this file). Only what the pill shows, at the library's 20 px preset: working (orbits.ts), searching (globe,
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

// The running pill's orb (#392), in place of the blinking dot. A PORT of Thinking Orbs by Jakub Antalik
// (libraries.dev, github.com/Jakubantalik/Libraries.dev, packages/thinking-orbs, MIT License, Copyright (c) 2026 Jakub
// Antalik; the notice is in full at the top of this file): its default state, "working", at its
// 20 px size - particles running on tilted orbits around a slowly turning dotted sphere, in amber on the dark pill
// (the library's tint: its ink ramp on #f59e0b instead of white).
// The numbers are the library's (spec/orbs-spec.json, src/engine/orbits.ts and core.ts):
//   orbits   3 (12 x the 20 px preset's count .238), each a tilted circle of radius R(.45 + .52 h1), R = .82 x 10 px,
//            its plane and speed (.25 + .55 h3, either way) from hashD(orbit, 1.7 / 5.2 / 8.9)
//   ghosts   10 dots along each orbit (40 x .238), radius .9 x 2.4, ink .72, alpha .5 (.4 + .6 depth)
//   workers  3 particles on each, radius (1.2 + 1.6 depth) x 2.4, ink .3 - .22 depth
//   radii    x (20 / 300)^.6, never under .3 px; drawn far to near; on a dark ground the colour is the tint x (1 - ink)
//   clock    t = seconds x 3.9 (the preset's speed); the sphere turns .12 t, tilted .3
//   still    with animations off (SPI_GETCLIENTAREAANIMATION): the one frame at t = .6
// This control only is drawn again, about 10 times a second (#414: fewer wake-ups for the pill; a particle moves two or
// three pixels a frame).
// Its State is the library's too (owner, 2026-11-18: the orb changes when the agent is paused or waits for the user):
//   working    the orbits above, amber: the agent is at work
//   paused     the library's `paused`: the frame stops where it was, in the pill's grey (the user paused it or took over)
//   listening  the library's "listening" state (mode wave, src/engine/lattice.ts frameWave) in the pause's blue: the
//              agent waits for the user (the pause card). At 20 px: rings 15 and lonDensity 40 x sqrt(.105) = 5 and 13,
//              radii x 1.6, speed 3.998; a sphere of dotted rings that a two-tempo wave swells, turning .18 t, tilted .38.
// "ORB <state>" on the pill's stdin sets it.
public class Orb : Control {
    [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action, uint param, out bool value, uint flags);
    const int Box = 20, Orbits = 3, Ghosts = 10, Workers = 3, MaxDots = 64;
    const double Speed = 3.9, Sized = 2.4, WaveSpeed = 3.998, WaveSized = 1.6;
    string state = "working";
    double frozen = 0.6;   // paused: the t the frame stopped at
    public string State {
        get { return state; }
        set {
            if (value != "paused" && value != "listening") value = "working";
            if (value == state) return;
            if (value == "paused") frozen = Now();
            state = value;
            Invalidate();
        }
    }
    double Now() { return tick == null ? 0.6 : clock.Elapsed.TotalSeconds * (state == "listening" ? WaveSpeed : Speed); }
    readonly System.Diagnostics.Stopwatch clock = new System.Diagnostics.Stopwatch();
    readonly int[] canvas = new int[Box * Box];
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hWnd);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hWnd, IntPtr dc);
    [DllImport("gdi32.dll")] static extern int SetDIBitsToDevice(IntPtr dc, int x, int y, int w, int h, int sx, int sy, int first, int lines, int[] bits, int[] info, uint usage);
    // BITMAPINFOHEADER for the canvas: 40 bytes, Box wide, top-down (a negative height), one plane, 32 bits a pixel.
    static readonly int[] header = { 40, Box, -Box, 1 | (32 << 16), 0, 0, 0, 0, 0, 0 };
    readonly double[] dots = new double[MaxDots * 6];   // x, y, z, radius, ink, alpha
    readonly int[] order = new int[MaxDots];
    int count;   // dots in this frame
    System.Windows.Forms.Timer tick;
    public Orb() {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.Opaque, true);
        Size = new System.Drawing.Size(Box, Box);
        bool animate;
        if (SystemParametersInfo(0x1042, 0, out animate, 0) && !animate) return;
        clock.Start();
        tick = new System.Windows.Forms.Timer();
        tick.Interval = 100;
        // Straight to the control's pixels: a frame through WM_PAINT cost several times the drawing itself.
        tick.Tick += (s, e) => {
            if (!IsHandleCreated || !Visible) return;
            Draw();
            IntPtr dc = GetDC(Handle);
            SetDIBitsToDevice(dc, 0, 0, Box, Box, 0, 0, 0, Box, canvas, header, 0);
            ReleaseDC(Handle, dc);
        };
        tick.Start();
    }
    // Deterministic hash in [0, 1) (core.ts hashD).
    static double Hash(double a, double b) { double h = Math.Sin(a * 12.9898 + b * 78.233) * 43758.5453; return h - Math.Floor(h); }
    protected override void OnPaint(PaintEventArgs e) {
        Draw();
        IntPtr dc = e.Graphics.GetHdc();
        SetDIBitsToDevice(dc, 0, 0, Box, Box, 0, 0, 0, Box, canvas, header, 0);
        e.Graphics.ReleaseHdc(dc);
    }
    // A dot of this frame, into its place far to near.
    void Add(double x, double y, double z, double r, double ink, double alpha) {
        if (count >= MaxDots) return;
        int n = count++;
        dots[6 * n] = x; dots[6 * n + 1] = y; dots[6 * n + 2] = z; dots[6 * n + 3] = r; dots[6 * n + 4] = ink; dots[6 * n + 5] = alpha;
        int at = n;
        for (; at > 0 && dots[6 * order[at - 1] + 2] > z; at--) order[at] = order[at - 1];
        order[at] = n;
    }
    // "listening" (lattice.ts frameWave) at 20 px.
    void Wave(double t) {
        double c = Box / 2.0, R = c * 0.874, rs = Math.Pow(Box / 300.0, 0.6);
        double yaw = t * 0.18, st = Math.Sin(0.38), ct = Math.Cos(0.38), sy = Math.Sin(yaw), cy = Math.Cos(yaw);
        const int rings = 5, lonDensity = 13;
        for (int ri = 0; ri <= rings; ri++) {
            double lat = -Math.PI / 2 + (double)ri / rings * Math.PI, cl = Math.Cos(lat), sl = Math.Sin(lat);
            // two waves, different tempi
            double w = 0.62 * Math.Sin(t * 2.1 - ri * 0.52) + 0.38 * Math.Sin(t * 1.27 + ri * 0.83);
            double rr = R * (0.88 + 0.105 * w), crest = Math.Max(0, w);
            int lons = Math.Max(1, (int)Math.Round(Math.Abs(cl) * lonDensity));
            for (int lj = 0; lj < lons; lj++) {
                double lon = (double)lj / lons * 2 * Math.PI;
                double x = cl * Math.Cos(lon) * rr, y = sl * rr, z = cl * Math.Sin(lon) * rr;
                double x1 = x * cy + z * sy, z1 = -x * sy + z * cy, y1 = y * ct - z1 * st, z2 = y * st + z1 * ct;
                double depth = (z2 / R + 1) / 2;
                Add(c + x1, c - y1, z2, Math.Max(0.3, (0.6 + 1.7 * depth) * WaveSized * (1 + 0.4 * crest) * rs), 0.66 - 0.56 * depth - 0.1 * crest, 1);
            }
        }
    }
    // One frame of the orb, into the canvas.
    void Draw() {
        double t = state == "paused" ? frozen : Now();
        count = 0;
        if (state == "listening") Wave(t); else Orbit(t);
        PaintDots();
    }
    // "working" (orbits.ts).
    void Orbit(double t) {
        double centre = Box / 2.0, R = centre * 0.82, scale = Math.Pow(Box / 300.0, 0.6);
        // The shared spin and tilt (core.ts makeProj).
        double yaw = t * 0.12, st = Math.Sin(0.3), ct = Math.Cos(0.3), sy = Math.Sin(yaw), cy = Math.Cos(yaw);
        for (int orbit = 0; orbit < Orbits; orbit++) {
            double h1 = Hash(orbit, 1.7), h2 = Hash(orbit, 5.2), h3 = Hash(orbit, 8.9);
            double ro = R * (0.45 + 0.52 * h1), th = h1 * 2 * Math.PI, phi = Math.Acos(2 * h2 - 1);
            // The orbit's plane: u and v at right angles to its normal.
            double nx = Math.Sin(phi) * Math.Cos(th), ny = Math.Cos(phi), nz = Math.Sin(phi) * Math.Sin(th);
            double ux = -ny, uy = nx, ul = Math.Max(1e-6, Math.Sqrt(ux * ux + uy * uy));
            ux /= ul; uy /= ul;
            double vx = -nz * uy, vy = nz * ux, vz = nx * uy - ny * ux;
            double speed = (0.25 + 0.55 * h3) * (h3 > 0.5 ? 1 : -1);
            for (int k = 0; k < Ghosts + Workers; k++) {
                bool ghost = k < Ghosts;
                double a = ghost ? k * 2 * Math.PI / Ghosts : t * speed + (k - Ghosts) * 2 * Math.PI / Workers + h2 * 6;
                double x = (ux * Math.Cos(a) + vx * Math.Sin(a)) * ro, y = (uy * Math.Cos(a) + vy * Math.Sin(a)) * ro, z = vz * Math.Sin(a) * ro;
                double x1 = x * cy + z * sy, z1 = -x * sy + z * cy, y1 = y * ct - z1 * st, z2 = y * st + z1 * ct;
                double depth = (z2 / ro + 1) / 2;
                Add(centre + x1, centre - y1, z2, Math.Max(0.3, (ghost ? 0.9 * Sized : (1.2 + 1.6 * depth) * Sized) * scale),
                    ghost ? 0.72 : 0.3 - 0.22 * depth, ghost ? 0.5 * (0.4 + 0.6 * depth) : 1);
            }
        }
    }
    // The dots, far to near, over the pill's colour: each pixel by how much of it the dot covers (drawn here, on
    // 400 pixels, and put on screen in one piece - forty anti-aliased GDI+ ellipses a frame cost far more). The tint is the
    // state's: amber at work, the pill's grey when paused, the pause's blue when it waits for the user.
    void PaintDots() {
        int R0 = 245, G0 = 158, B0 = 11;
        if (state == "paused") { R0 = 140; G0 = 146; B0 = 158; } else if (state == "listening") { R0 = 59; G0 = 130; B0 = 246; }
        int back = BackColor.ToArgb();
        for (int i = 0; i < canvas.Length; i++) canvas[i] = back;
        for (int i = 0; i < count; i++) {
            int d = order[i];
            double dx = dots[6 * d], dy = dots[6 * d + 1], r = dots[6 * d + 3];
            double alpha = dots[6 * d + 5] * Math.Min(1, Math.PI * r * r);   // a dot smaller than a pixel covers that much of it
            double lit = 1 - Math.Min(1, Math.Max(0, dots[6 * d + 4]));
            int tr = (int)(R0 * lit), tg = (int)(G0 * lit), tb = (int)(B0 * lit);   // the tint, fading toward black with the ink
            for (int py = Math.Max(0, (int)(dy - r - 1)); py <= Math.Min(Box - 1, (int)(dy + r + 1)); py++) {
                for (int px = Math.Max(0, (int)(dx - r - 1)); px <= Math.Min(Box - 1, (int)(dx + r + 1)); px++) {
                    double ex = px + 0.5 - dx, ey = py + 0.5 - dy, cover = r + 0.5 - Math.Sqrt(ex * ex + ey * ey);
                    if (cover <= 0) continue;
                    int a = (int)(256 * alpha * Math.Min(1, cover)), c = canvas[py * Box + px];
                    int cr = (c >> 16) & 255, cg = (c >> 8) & 255, cb = c & 255;
                    canvas[py * Box + px] = ((cr + ((tr - cr) * a >> 8)) << 16) | ((cg + ((tg - cg) * a >> 8)) << 8) | (cb + ((tb - cb) * a >> 8));
                }
            }
        }
    }
}

// clawdcursor realtime's microphone, in the orb's place (owner: "when I use the hotkey, I see a listening icon"): a mic glyph,
// and while it listens four level bars that follow the voice. Dim = the mic is not recording (idle, or dormant: only the wake
// word is listened for); bright = it records. Never drawn bright while the mic is closed: the parent only says "listening"
// once audio really arrives. Drawn with GDI+ in this control only; "Level" (0..1) comes about ten times a second.
public class MicIcon : Control {
    bool lit = false, bars = false;
    double level = 0;
    public MicIcon() {
        SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint, true);
        Size = new System.Drawing.Size(38, 20);
    }
    // Bright and with bars while listening; bright without bars while transcribing; dim otherwise.
    public void Set(bool bright, bool showBars) { lit = bright; bars = showBars; if (!showBars) level = 0; Invalidate(); }
    public double Level { get { return level; } set { level = Math.Max(0, Math.Min(1, value)); if (bars) Invalidate(); } }
    protected override void OnPaint(PaintEventArgs e) {
        var g = e.Graphics;
        g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
        System.Drawing.Color c = lit ? System.Drawing.Color.FromArgb(59, 130, 246) : System.Drawing.Color.FromArgb(102, 108, 120);
        using (var pen = new System.Drawing.Pen(c, 1.6f))
        using (var fill = new System.Drawing.SolidBrush(c)) {
            // the capsule
            var cap = new System.Drawing.RectangleF(5.5f, 2.5f, 7f, 10.5f);
            using (var path = new System.Drawing.Drawing2D.GraphicsPath()) {
                path.AddArc(cap.X, cap.Y, cap.Width, cap.Width, 180, 180);
                path.AddArc(cap.X, cap.Bottom - cap.Width, cap.Width, cap.Width, 0, 180);
                path.CloseFigure();
                if (lit) g.FillPath(fill, path); else g.DrawPath(pen, path);
            }
            // the cradle, the stem and the foot
            g.DrawArc(pen, 2.5f, 5.5f, 13f, 10f, 0, 180);
            g.DrawLine(pen, 9f, 15.5f, 9f, 18f);
            g.DrawLine(pen, 6f, 18f, 12f, 18f);
            if (bars) {
                // four bars, each with its own share of the level, so the group moves like a voice
                double[] share = { 0.55, 1.0, 0.8, 0.45 };
                for (int i = 0; i < 4; i++) {
                    double v = Math.Max(0.12, Math.Min(1, level * share[i] * 1.6));
                    float h = (float)(3 + 13 * v);
                    g.FillRectangle(fill, 20 + i * 4.5f, 10 - h / 2, 2.6f, h);
                }
            }
        }
    }
}
'@

$form = New-Object NoActivateBannerForm
$form.FormBorderStyle = 'None'
$form.ShowInTaskbar   = $false
$form.TopMost         = $true
$form.StartPosition   = 'Manual'
$form.BackColor       = [System.Drawing.Color]::FromArgb(22, 24, 29)
$form.Size            = New-Object System.Drawing.Size(430, 40)

$blue   = [System.Drawing.Color]::FromArgb(59, 130, 246)
$muted  = [System.Drawing.Color]::FromArgb(140, 146, 158)
$script:edge = [System.Drawing.Color]::FromArgb(58, 62, 72)   # the 1px outline; blue on the paused card

function New-RoundPath([int]$w, [int]$h, [int]$r) {
    $gp = New-Object System.Drawing.Drawing2D.GraphicsPath
    $gp.AddArc(0, 0, $r*2, $r*2, 180, 90)
    $gp.AddArc($w - $r*2, 0, $r*2, $r*2, 270, 90)
    $gp.AddArc($w - $r*2, $h - $r*2, $r*2, $r*2, 0, 90)
    $gp.AddArc(0, $h - $r*2, $r*2, $r*2, 90, 90)
    $gp.CloseFigure()
    return $gp
}
function Set-Round($c, [int]$r) { $c.Region = New-Object System.Drawing.Region((New-RoundPath $c.Width $c.Height $r)) }

# Top-center of the monitor the foreground window is on (where the agent is working; the primary when there is
# none), 8px below the edge; rounded corners and a thin outline.
$script:radius = 18
$script:userPos = $null   # where the user dragged the pill to; it stays there for the life of this process
function Get-OnScreen($p, $f) {
    $wa = [System.Windows.Forms.Screen]::FromRectangle((New-Object System.Drawing.Rectangle($p, $f.Size))).WorkingArea
    New-Object System.Drawing.Point([Math]::Max($wa.X, [Math]::Min($p.X, $wa.Right - $f.Width)), [Math]::Max($wa.Y, [Math]::Min($p.Y, $wa.Bottom - $f.Height)))
}
function Set-PillShape($f, [int]$r) {
    $script:radius = $r
    $fg = [NoActivateBannerForm]::GetForegroundWindow()
    $screen = if ($fg -ne [IntPtr]::Zero) { [System.Windows.Forms.Screen]::FromHandle($fg).WorkingArea }
              else { [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea }
    $at = New-Object System.Drawing.Point(
        [int]($screen.X + ($screen.Width - $f.Width) / 2), [int]($screen.Y + 8))
    if ($script:userPos) { $at = Get-OnScreen $script:userPos $f }
    if ($f.Location -ne $at) { $f.Location = $at }
    # A new outline only for a new size: this runs on every tick of the clock, and cutting the window's shape again
    # and painting the whole pill each second cost more than everything else the pill does.
    $shape = '{0}x{1}r{2}' -f $f.Width, $f.Height, $r
    if ($script:shape -ne $shape) {
        $script:shape = $shape
        Set-Round $f $r
        $f.Invalidate()
    }
}
# Dragging: the pill's body (the form and its plain labels, never a button or the reply box) moves it. Done by hand with
# the mouse (a control keeps the mouse until release), so the window is never activated.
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

# No amber ring when the pill appears (owner, 2026-11-19: an amber ring round the pill read as the agent outlining it).
$form.Add_Paint({
    param($s, $e)
    $e.Graphics.SmoothingMode = 'AntiAlias'
    $pen = New-Object System.Drawing.Pen($script:edge, 1)
    $e.Graphics.DrawPath($pen, (New-RoundPath ($form.Width - 1) ($form.Height - 1) $script:radius))
    $pen.Dispose()
})

# The window the user was in when they pressed a button — focus goes back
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

# ── PAUSED: the user's turn ──────────────────────────────────────────────────
if ($env:CLAWD_BANNER_MODE -eq 'paused') {
    $script:hoverBase = @{}
    $form.Width = 460
    $script:edge = $blue
    $pad = 18

    # The orb, waiting for the user: the library's "listening" state, in the pause's blue (class Orb).
    $dot = New-Object Orb
    $dot.BackColor = $form.BackColor
    $dot.State     = 'listening'
    $dot.Location  = New-Object System.Drawing.Point(($pad - 4), 10)

    $title = New-Object System.Windows.Forms.Label
    $sep = ' ' + [char]0x00B7 + ' '   # a middle dot; non-ASCII stays out of the file (PowerShell 5.1 reads it as ANSI)
    $title.Text      = 'ClawdCursor' + $sep + 'waiting for you'
    if ($env:CLAWD_BANNER_APP) { $title.Text += $sep + $env:CLAWD_BANNER_APP }
    $title.UseMnemonic = $false
    $title.Font      = New-Object System.Drawing.Font('Segoe UI Semibold', 9)
    $title.ForeColor = [System.Drawing.Color]::FromArgb(147, 180, 245)
    $title.BackColor = [System.Drawing.Color]::Transparent
    $title.AutoSize  = $true
    $title.Location  = New-Object System.Drawing.Point(($pad + 20), 13)

    $msg = New-Object System.Windows.Forms.Label
    $msg.Text        = [string]$env:CLAWD_BANNER_MESSAGE
    $msg.UseMnemonic = $false
    $msg.Font        = New-Object System.Drawing.Font('Segoe UI', 10.5)
    $msg.ForeColor   = [System.Drawing.Color]::FromArgb(232, 234, 237)
    $msg.BackColor   = [System.Drawing.Color]::Transparent
    $msg.AutoSize    = $true
    $msg.MaximumSize = New-Object System.Drawing.Size(($form.Width - 2 * $pad), 0)
    $msg.Location    = New-Object System.Drawing.Point($pad, 38)
    $msgH = $msg.GetPreferredSize((New-Object System.Drawing.Size(($form.Width - 2 * $pad), 0))).Height

    # Labels styled as buttons: a real Button takes focus on click, and this
    # window must never pull focus from the field the user is typing in.
    function New-PillButton([string]$text, [string]$line, [int]$x, [int]$y, $bg) {
        $b = New-Object System.Windows.Forms.Label
        $b.Text      = $text
        $b.UseMnemonic = $false
        $b.Font      = New-Object System.Drawing.Font('Segoe UI Semibold', 9.5)
        $b.ForeColor = [System.Drawing.Color]::White
        $b.BackColor = $bg
        $b.TextAlign = 'MiddleCenter'
        $b.Size      = New-Object System.Drawing.Size(110, 30)
        $b.Location  = New-Object System.Drawing.Point($x, $y)
        $b.Cursor    = [System.Windows.Forms.Cursors]::Hand
        $b.Tag       = $line
        $b.Add_SizeChanged({ param($s, $e) Set-Round $s 8 })
        $b.Add_MouseEnter({ param($s, $e) $script:hoverBase[$s] = $s.BackColor; $s.BackColor = [System.Windows.Forms.ControlPaint]::Light($s.BackColor, 0.15) })
        $b.Add_MouseLeave({ param($s, $e) if ($script:hoverBase.ContainsKey($s)) { $s.BackColor = $script:hoverBase[$s]; $script:hoverBase.Remove($s) } })
        Set-Round $b 8
        $b.Add_MouseDown({
            # The user's own window — never the pill itself (it is foreground once the user typed an answer).
            $fg = [NoActivateBannerForm]::GetForegroundWindow()
            if ($fg -ne $form.Handle) { $script:userWindow = $fg }
        })
        if ($line) { $b.Add_Click({ param($sender, $e) Send-Click ([string]$sender.Tag) }) }
        return $b
    }
    $gray = [System.Drawing.Color]::FromArgb(44, 48, 57)
    $dim  = $muted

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

    $y = 38 + $msgH + 14
    for ($i = 0; $i -lt $choices.Count; $i++) {
        $cb = New-PillButton ([string]$choices[$i]) ('BANNER_CHOICE ' + $i) $pad $y ([System.Drawing.Color]::FromArgb(34, 38, 46))
        $cb.Font      = New-Object System.Drawing.Font('Segoe UI', 10)
        $cb.TextAlign = 'MiddleLeft'
        $cb.Padding   = New-Object System.Windows.Forms.Padding(10, 0, 10, 0)
        $cb.AutoEllipsis = $true
        $cb.Size      = New-Object System.Drawing.Size(($form.Width - 2 * $pad), 34)
        [void]$extra.Add($cb)
        $y += 40
    }
    if ($choices.Count -gt 0) { $y += 6 }

    # The text box. With `input` it is on the card from the start (a click into it takes the keyboard); without, it is
    # "Something else": the buttons give way to the box + Send. Sent as BANNER_REPLY <base64 UTF-8> (one line, whatever
    # was typed).
    $reply = New-Object System.Windows.Forms.TextBox
    $reply.Font        = New-Object System.Drawing.Font('Segoe UI', 10)
    $reply.BackColor   = [System.Drawing.Color]::FromArgb(34, 38, 46)
    $reply.ForeColor   = [System.Drawing.Color]::White
    $reply.BorderStyle = 'FixedSingle'
    $reply.Visible     = $false
    $send = New-PillButton 'Send' '' ($form.Width - $pad - 76) 0 $blue
    $send.Size    = New-Object System.Drawing.Size(76, 30)
    $send.Visible = $false
    if ($hasInput) {
        $ph = [string]$inputCfg.placeholder
        if ($ph) {
            $hint = New-Object System.Windows.Forms.Label
            $hint.Text = $ph; $hint.UseMnemonic = $false
            $hint.Font = New-Object System.Drawing.Font('Segoe UI', 9); $hint.ForeColor = $dim
            $hint.BackColor = [System.Drawing.Color]::Transparent
            $hint.AutoSize = $false; $hint.AutoEllipsis = $true
            $hint.Size = New-Object System.Drawing.Size(($form.Width - 2 * $pad), 16)
            $hint.Location = New-Object System.Drawing.Point($pad, $y)
            [void]$extra.Add($hint)
            $y += 20
        }
        $boxH = 26
        if ($multi) { $boxH = 66; $reply.Multiline = $true; $reply.AcceptsReturn = $true; $reply.ScrollBars = 'Vertical' }
        $reply.Location = New-Object System.Drawing.Point($pad, $y)
        $reply.Size     = New-Object System.Drawing.Size(($form.Width - 2 * $pad - 84), $boxH)
        $reply.Visible  = $true
        $send.Location  = New-Object System.Drawing.Point(($form.Width - $pad - 76), $y)
        $send.Visible   = $true
        $y += [Math]::Max($boxH, 30) + 2
        $warn = New-Object System.Windows.Forms.Label
        $warn.Text = 'Don''t type passwords here'
        $warn.Font = New-Object System.Drawing.Font('Segoe UI', 9); $warn.ForeColor = $dim
        $warn.BackColor = [System.Drawing.Color]::Transparent
        $warn.AutoSize = $false
        $warn.Size = New-Object System.Drawing.Size(($form.Width - 2 * $pad), 16)
        $warn.Location = New-Object System.Drawing.Point($pad, $y)
        [void]$extra.Add($warn)
        $y += 26
    }

    # The row: "Something else..." on the left; End task and Resume on the right (Resume is the main button unless
    # the choices are the answer).
    $btnY = $y
    $resumeColor = $blue
    if ($choices.Count -gt 0) { $resumeColor = $gray }
    $yes = New-PillButton 'Resume' 'BANNER_RESUME' ($form.Width - $pad - 96) $btnY $resumeColor
    $yes.Size = New-Object System.Drawing.Size(96, 30)
    $no  = New-PillButton 'End task' 'BANNER_END' ($form.Width - $pad - 96 - 8 - 96) $btnY $gray
    $no.Size = New-Object System.Drawing.Size(96, 30)
    $no.ForeColor = [System.Drawing.Color]::FromArgb(248, 113, 113)
    if ($hasInput) {
        $other = $null   # the box is already there
    } else {
        $other = New-PillButton ('Something else' + [char]0x2026) '' $pad $btnY $gray
        $other.Size = New-Object System.Drawing.Size(132, 30)
        $other.ForeColor = [System.Drawing.Color]::FromArgb(147, 180, 245)
        $reply.Location = New-Object System.Drawing.Point($pad, ($btnY + 3))
        $reply.Size     = New-Object System.Drawing.Size(($form.Width - 2 * $pad - 84), 26)
        $send.Location  = New-Object System.Drawing.Point(($form.Width - $pad - 76), $btnY)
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

    $form.Height = $btnY + 30 + 16
    foreach ($ctl in @($dot, $title, $msg) + @($extra) + @($yes, $other, $no, $reply, $send)) { if ($ctl) { $form.Controls.Add($ctl) } }
    Set-PillShape $form 14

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
    $form.Add_Shown({ $form.StartStdinCommands() })
    [System.Windows.Forms.Application]::Run($form)
    exit 0
}

# ── RUNNING: desktop control in progress ─────────────────────────────────────
# [dot] ClawdCursor  Typing in Edge  0:42  [Pause] [Stop]
$form.Height = 38

function New-PillLabel([string]$text, [string]$font, [float]$size, $color) {
    $l = New-Object System.Windows.Forms.Label
    $l.Text = $text; $l.UseMnemonic = $false
    $l.Font = New-Object System.Drawing.Font($font, $size)
    $l.ForeColor = $color
    # The pill's own colour, not Transparent: a transparent label repaints the whole pill under it (the outline, in the
    # script's Paint handler) each time its text changes - the clock, every second (#414).
    $l.BackColor = $form.BackColor
    $l.AutoSize = $true
    return $l
}
$dot      = New-Object Orb
$dot.BackColor = $form.BackColor
$brand    = New-PillLabel 'ClawdCursor' 'Segoe UI Semibold' 9 $muted
$activity = New-PillLabel 'Working' 'Segoe UI Semibold' 9.5 ([System.Drawing.Color]::White)
$elapsed  = New-PillLabel '0:00' 'Segoe UI' 9 $muted
# The pill keeps one small size (owner, 2026-11-19: never growing with its text, and "small like it was before"). The
# activity shows through a window as wide as "running in background"; text that does not fit runs through it like an
# LED marquee sign, round and round. The clock has room for 99:59.
$track = New-Object System.Windows.Forms.Panel
$track.BackColor = $form.BackColor
$track.Size = New-Object System.Drawing.Size(([System.Windows.Forms.TextRenderer]::MeasureText('running in background', $activity.Font).Width), $activity.PreferredHeight)
$track.Controls.Add($activity)
$script:loop = 0                                     # px from one copy of the text to the next; 0: it fits and stands still
$script:still = [Diagnostics.Stopwatch]::StartNew()  # a new text stands still a moment before it runs
function Set-Activity([string]$t) {
    $one = [System.Windows.Forms.TextRenderer]::MeasureText($t, $activity.Font).Width
    if ($one -le $track.Width) { $script:loop = 0; $activity.Text = $t }
    else {
        $two = $t + '      ' + $t
        $script:loop = [System.Windows.Forms.TextRenderer]::MeasureText($two, $activity.Font).Width - $one
        $activity.Text = $two
    }
    $activity.Location = New-Object System.Drawing.Point(0, 0)
    $script:still.Restart()
}
Set-Activity $(if ($env:CLAWD_BANNER_ACTIVITY) { [string]$env:CLAWD_BANNER_ACTIVITY } else { 'Working' })
$marquee = New-Object System.Windows.Forms.Timer
$marquee.Interval = 30
$marquee.Add_Tick({
    if ($script:loop -le 0 -or $script:still.ElapsedMilliseconds -lt 1200) { return }
    $x = $activity.Left - 1
    if ($x -le -$script:loop) { $x += $script:loop }
    $activity.Left = $x
})
$elapsed.AutoSize = $false
$elapsed.TextAlign = 'MiddleLeft'
$elapsed.Size = New-Object System.Drawing.Size(([System.Windows.Forms.TextRenderer]::MeasureText('99:59', $elapsed.Font).Width), $elapsed.PreferredHeight)

# Stop: a click stops (as a double-click anywhere does). A label, not a Button: a Button takes focus on click.
$stop = New-PillLabel 'Stop' 'Segoe UI Semibold' 9 ([System.Drawing.Color]::FromArgb(252, 165, 165))
$stop.AutoSize  = $false
$stop.TextAlign = 'MiddleCenter'
$stop.BackColor = [System.Drawing.Color]::FromArgb(64, 30, 33)
$stop.Size      = New-Object System.Drawing.Size(52, 24)
$stop.Cursor    = [System.Windows.Forms.Cursors]::Hand
Set-Round $stop 6
$stop.Add_MouseEnter({ $stop.BackColor = [System.Drawing.Color]::FromArgb(92, 38, 42) })
$stop.Add_MouseLeave({ $stop.BackColor = [System.Drawing.Color]::FromArgb(64, 30, 33) })

# Pause: the agent waits, background work included, until Resume here (owner, 2026-11-18). The parent decides: it answers
# "HELD ON" and the button becomes Resume. Only a line on stdout: the pill stays.
$holdIdle = [System.Drawing.Color]::FromArgb(58, 62, 72)
$holdHover = [System.Drawing.Color]::FromArgb(78, 84, 96)
$resumeIdle = [System.Drawing.Color]::FromArgb(37, 99, 235)
$resumeHover = [System.Drawing.Color]::FromArgb(59, 130, 246)
$hold = New-PillLabel 'Pause' 'Segoe UI Semibold' 9 ([System.Drawing.Color]::White)
$hold.AutoSize  = $false
$hold.TextAlign = 'MiddleCenter'
$hold.BackColor = $holdIdle
$hold.Size      = New-Object System.Drawing.Size(60, 24)
$hold.Cursor    = [System.Windows.Forms.Cursors]::Hand
$hold.Tag       = 'BANNER_PAUSE'
Set-Round $hold 6
$hold.Add_MouseEnter({ $hold.BackColor = if ($hold.Tag -eq 'BANNER_RESUME') { $resumeHover } else { $holdHover } })
$hold.Add_MouseLeave({ $hold.BackColor = if ($hold.Tag -eq 'BANNER_RESUME') { $resumeIdle } else { $holdIdle } })
$hold.Add_Click({ [Console]::Out.WriteLine([string]$hold.Tag); [Console]::Out.Flush() })

# clawdcursor realtime (MIC / LEVEL / LINES on stdin): a mic in the orb's place, a text for each state, and the thread of the
# last lines under the pill. Until the first MIC line ($script:mic is null) the pill is exactly the one above.
$micIcon = New-Object MicIcon
$micIcon.BackColor = $form.BackColor
$micIcon.Visible = $false
$script:mic = $null
$script:workText = if ($env:CLAWD_BANNER_ACTIVITY) { [string]$env:CLAWD_BANNER_ACTIVITY } else { 'Working' }
$script:threadRows = @()
$script:rowH = 18
$trackDefault = $track.Width
$dormantText = "Dormant $([char]0x00B7) say 'hey realtime'"
$trackDormant = [System.Windows.Forms.TextRenderer]::MeasureText($dormantText, $activity.Font).Width
$form.Controls.Add($micIcon)

function Update-Layout {
    $busy = ($null -eq $script:mic) -or ($script:mic -eq 'working')   # the clock and Pause belong to work in progress
    $dot.Visible = $busy; $micIcon.Visible = -not $busy
    $elapsed.Visible = $busy; $hold.Visible = $busy
    $x = 12
    $dot.Location = New-Object System.Drawing.Point(($x - 2), 9)
    $micIcon.Location = New-Object System.Drawing.Point(($x - 2), 9)
    $x += $(if ($busy) { $dot.Width } else { $micIcon.Width }) + 2
    $brand.Location = New-Object System.Drawing.Point($x, 11);        $x += $brand.PreferredWidth + 4
    $track.Location = New-Object System.Drawing.Point($x, 10);        $x += $track.Width + 6
    if ($busy) { $elapsed.Location = New-Object System.Drawing.Point($x, 11); $x += $elapsed.Width + 10 }
    $holdX = $x
    if ($busy) { $x += $hold.Width + 6 }
    $stopX = $x
    $x += $stop.Width + 7
    # The thread needs room: the pill is then as wide as 340 px, with Pause and Stop at its right edge.
    $rows = $script:threadRows.Count
    if ($rows -gt 0 -and $x -lt 340) { $shift = 340 - $x; $holdX += $shift; $stopX += $shift; $x = 340 }
    $hold.Location = New-Object System.Drawing.Point($holdX, 7)
    $stop.Location = New-Object System.Drawing.Point($stopX, 7)
    $form.Width = $x
    for ($i = 0; $i -lt $rows; $i++) {
        $r = $script:threadRows[$i]
        $r.Location = New-Object System.Drawing.Point(14, (38 + 2 + $i * $script:rowH))
        $r.Width = $form.Width - 28
    }
    $form.Height = if ($rows -gt 0) { 38 + 2 + $rows * $script:rowH + 8 } else { 38 }
    # Every time, not only on a new width: the work may have moved to another monitor.
    Set-PillShape $form $(if ($rows -gt 0) { 16 } else { 19 })
}
Update-Layout

# What the pill says in each state (owner: the activity text is blank when idle).
function Set-MicState([string]$state) {
    if (@('idle', 'listening', 'transcribing', 'working', 'dormant') -notcontains $state) { return }
    $script:mic = $state
    $track.Width = if ($state -eq 'dormant') { $trackDormant } else { $trackDefault }
    switch ($state) {
        'idle'         { $micIcon.Set($false, $false); Set-Activity '' }
        'listening'    { $micIcon.Set($true, $true);   Set-Activity 'Listening' }
        'transcribing' { $micIcon.Set($true, $false);  Set-Activity ('Transcribing' + [char]0x2026) }
        'dormant'      { $micIcon.Set($false, $false); Set-Activity $dormantText }
        'working'      { $micIcon.Set($false, $false); Set-Activity $script:workText; $clock.Restart() }
    }
    Update-Layout
}
function Set-Thread($json) {
    foreach ($r in $script:threadRows) { $form.Controls.Remove($r); $r.Dispose() }
    $script:threadRows = @()
    $items = @()
    try { $items = @($json | ConvertFrom-Json) } catch { }
    foreach ($it in ($items | Select-Object -Last 3)) {
        if (-not $it -or -not $it.t) { continue }
        $color = if ($it.d) { [System.Drawing.Color]::FromArgb(112, 118, 130) } else { [System.Drawing.Color]::White }
        $l = New-PillLabel ([string]$it.t) 'Segoe UI' 9 $color
        $l.AutoSize = $false
        $l.AutoEllipsis = $true
        $l.Height = $script:rowH
        $l.TextAlign = 'MiddleLeft'
        $form.Controls.Add($l)
        Enable-Drag $l
        $script:threadRows += $l
    }
    Update-Layout
}

$form.add_ActivityChanged([Action[string]]{
    param($t)
    # Realtime: the agent's activity text shows only while it works; in the other states the pill says what it is doing itself.
    $script:workText = $t
    if ($null -eq $script:mic -or $script:mic -eq 'working') { Set-Activity $t; Update-Layout }
})
$form.add_MicChanged([Action[string]]{ param($s) Set-MicState $s })
$form.add_LevelChanged([Action[double]]{ param($v) $micIcon.Level = $v })
$form.add_LinesChanged([Action[string]]{ param($j) Set-Thread $j })
$form.add_OrbChanged([Action[string]]{ param($s) $dot.State = $s })
$form.add_HeldChanged([Action[bool]]{
    param($on)
    if ($on) { $hold.Text = 'Resume'; $hold.Tag = 'BANNER_RESUME'; $hold.BackColor = $resumeIdle }
    else     { $hold.Text = 'Pause';  $hold.Tag = 'BANNER_PAUSE';  $hold.BackColor = $holdIdle }
})

# The clock counts from when the pill appeared (the orb moves by itself).
$clock = [System.Diagnostics.Stopwatch]::StartNew()
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 700
$timer.Add_Tick({
    $s = [int]$clock.Elapsed.TotalSeconds
    $t = '{0}:{1:00}' -f [int][Math]::Floor($s / 60), ($s % 60)
    if ($elapsed.Text -ne $t) { $elapsed.Text = $t; Update-Layout }
    $form.KeepOnTop()
})
$timer.Start()
$marquee.Start()

$stopHandler = { Send-Line 'BANNER_STOP' }
$stop.Add_Click($stopHandler)
$form.Add_MouseDoubleClick($stopHandler)
foreach ($c in @($dot, $micIcon, $brand, $track, $activity, $elapsed)) { $c.Add_MouseDoubleClick($stopHandler) }

foreach ($c in @($form, $dot, $micIcon, $brand, $track, $activity, $elapsed)) { Enable-Drag $c }
$form.Add_Shown({ $form.StartStdinCommands() })
[System.Windows.Forms.Application]::Run($form)

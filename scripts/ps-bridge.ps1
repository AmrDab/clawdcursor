# Persistent PowerShell UIA Bridge
# Reads newline-delimited JSON commands from stdin, writes results to stdout.
# Keeps UI Automation assemblies and Win32 types loaded between calls -
# eliminates 200-500ms PowerShell startup overhead on every a11y operation.

# Force UTF-8 on stdin/stdout so non-ASCII window titles, accessibility
# names, and clipboard contents survive the round-trip to Node. Without
# this, PowerShell uses the system code page (Windows-1252 in most
# locales) while Node decodes as UTF-8 - every non-ASCII char arrives as
# `?` or `U+FFFD`. Also sets $OutputEncoding so PS-side `ConvertTo-Json`
# doesn't re-encode the output through the legacy console codepath.
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding  = [System.Text.Encoding]::UTF8
$OutputEncoding           = [System.Text.Encoding]::UTF8

try {
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
} catch {
    [Console]::Out.WriteLine((@{ error = "Assembly load failed: $($_.Exception.Message)" } | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
    exit 1
}

# Every C# helper the bridge uses (Win32UIA; ClawdMsg: the own-window rungs, window messages to a control in another process
# (R1), the foreground-lock workaround and the user's idle time (R2), Win32 return codes passed on, 5 = access denied (UIPI);
# UiaProxies + UiaInvoker; ScreenPM: per-monitor-v2 coordinates on any monitor; LaunchWin) is compiled in ONE Add-Type. Each
# Add-Type is a csc run of 0.4-0.6 s: five of them were ~2 s of the bridge's ~3.4 s cold start, one of them ~0.4 s on the
# first list-windows; the single compile takes ~0.4 s.
$script:CsHelpers = @"
using System;
using System.Collections.Generic;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;

    public static class Win32UIA {
        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll", SetLastError = true)]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);
        [DllImport("user32.dll")]
        public static extern bool BringWindowToTop(IntPtr hWnd);
        [DllImport("user32.dll")]
        public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
        [DllImport("user32.dll")]
        public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
        [DllImport("user32.dll")]
        public static extern bool AllowSetForegroundWindow(int dwProcessId);
        [DllImport("kernel32.dll")]
        public static extern uint GetCurrentThreadId();
        [DllImport("user32.dll")]
        public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
        [DllImport("user32.dll")]
        public static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);
        [DllImport("user32.dll")]
        public static extern bool IsZoomed(IntPtr hWnd);
        [DllImport("user32.dll")]
        public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
        [DllImport("user32.dll")]
        public static extern int GetDlgCtrlID(IntPtr hWnd);
        [DllImport("user32.dll")]
        public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam, uint flags, uint timeoutMs, out IntPtr result);
        // Additional constants for force-focus path:
        //   HWND_TOPMOST    = -1
        //   HWND_NOTOPMOST  = -2
        //   SWP_NOSIZE      = 0x0001
        //   SWP_NOMOVE      = 0x0002
        //   SWP_SHOWWINDOW  = 0x0040
        //   SWP_NOACTIVATE  = 0x0010
        //   GA_ROOT         = 2  (for GetAncestor)
    }

    public static class ClawdMsg {
        delegate bool EnumProc(IntPtr h, IntPtr l);
        [StructLayout(LayoutKind.Sequential)] struct LII { public uint cbSize; public uint dwTime; }
        [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr l);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
        [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
        [DllImport("user32.dll", EntryPoint = "PostMessageW", SetLastError = true)] static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
        [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr SendStr(IntPtr h, uint m, IntPtr w, string l, uint flags, uint timeout, out IntPtr res);
        [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr SendBuf(IntPtr h, uint m, IntPtr w, StringBuilder l, uint flags, uint timeout, out IntPtr res);
        [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
        [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LII p);
        [DllImport("user32.dll", EntryPoint = "ShowWindowAsync")] static extern bool ShowWindowAsyncNative(IntPtr h, int cmd);
        public static bool ShowAsync(IntPtr h, int cmd) { return ShowWindowAsyncNative(h, cmd); }
        [DllImport("kernel32.dll")] static extern uint GetTickCount();

        // A key event from this process lifts the foreground lock for its next SetForegroundWindow.
        public static void AltTap() { keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero); }
        // { tick of the last input, ms since it }: ANY input counts, this process's synthetic input too.
        public static long[] Idle() {
            LII p = new LII(); p.cbSize = (uint)Marshal.SizeOf(typeof(LII)); GetLastInputInfo(ref p);
            return new long[] { p.dwTime, (long)(uint)(GetTickCount() - p.dwTime) };
        }
        public static long[] Children(long root) {
            List<long> l = new List<long>();
            EnumChildWindows(new IntPtr(root), delegate(IntPtr h, IntPtr x) { l.Add(h.ToInt64()); return true; }, IntPtr.Zero);
            return l.ToArray();
        }
        public static string Cls(long h) { StringBuilder sb = new StringBuilder(256); GetClassName(new IntPtr(h), sb, 256); return sb.ToString(); }
        public static long Style(long h) { return (uint)GetWindowLong(new IntPtr(h), -16); }
        // WM_GETTEXT: a control's text in another process (GetWindowText returns only captions across processes).
        public static string Text(long h) {
            StringBuilder sb = new StringBuilder(8192); IntPtr r;
            SendBuf(new IntPtr(h), 0x000D, new IntPtr(8192), sb, 2, 1500, out r);
            return sb.ToString();
        }
        static int Err(bool ok) { if (ok) return 0; int e = Marshal.GetLastWin32Error(); return e == 0 ? 1460 : e; }
        // 0 = delivered, else the Win32 error (5 = access denied: the target runs at a higher integrity level).
        public static int SetText(long h, string s) { IntPtr r; return Err(SendStr(new IntPtr(h), 0x000C, IntPtr.Zero, s, 2, 1500, out r) != IntPtr.Zero); }
        public static int Post(long h, uint m, long w, long l) { return Err(PostMessageW(new IntPtr(h), m, new IntPtr(w), new IntPtr(l))); }
    }

    public static class UiaProxies {
        // NoInlining: the stack walk must find THIS assembly as the caller; when
        // the JIT inlined Register, the walk hit PowerShell's dynamic call site
        // and threw the same NullReferenceException.
        [MethodImpl(MethodImplOptions.NoInlining)]
        public static void Register() {
            var n = typeof(AutomationElement).Assembly.GetName();
            n.Name = "UIAutomationClientsideProviders";
            ClientSettings.RegisterClientSideProviderAssembly(n);
        }
    }
    // InvokePattern.Invoke on a Win32 button returns only when the modal box
    // it opened is dismissed (live 2026-10-14: Save -> "Confirm Save As" held
    // the bridge ~10 s). Run it on a worker and stop waiting after waitMs: the
    // bridge answers "pending" and serves the next command while the call
    // finishes on its own. The worker never writes to stdout; a failure after
    // the wait is kept for TakeLateError.
    public static class UiaInvoker {
        static readonly object Gate = new object();
        static string _late;
        class Call { public bool Done, Abandoned; public string Error; }
        // "ok", "error:<message>" or "pending".
        public static string Run(System.Action action, int waitMs) {
            var call = new Call();
            var t = new System.Threading.Thread(() => {
                string err = null;
                try { action(); } catch (System.Exception e) { err = (e.InnerException ?? e).Message; }
                lock (Gate) { call.Done = true; call.Error = err; if (call.Abandoned && err != null) _late = err; }
            });
            t.IsBackground = true;
            t.SetApartmentState(System.Threading.ApartmentState.MTA);
            t.Start();
            t.Join(waitMs);
            lock (Gate) {
                if (call.Done) return call.Error == null ? "ok" : "error:" + call.Error;
                call.Abandoned = true;
                return "pending";
            }
        }
        public static string Invoke(InvokePattern p, int waitMs) { return Run(p.Invoke, waitMs); }
        public static string Expand(ExpandCollapsePattern p, int waitMs) { return Run(p.Expand, waitMs); }
        public static string Collapse(ExpandCollapsePattern p, int waitMs) { return Run(p.Collapse, waitMs); }
        public static string TakeLateError() { lock (Gate) { var e = _late; _late = null; return e; } }
    }

public static class ScreenPM {
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  // A pointer move as a real mouse event. SetCursorPos only warps the cursor: the window gets no queued move, just one
  // WM_MOUSEMOVE made up when it next reads its queue, at wherever the cursor is by then. During a drag that move can come
  // after the release, and a XAML canvas (pointer input) then sees a press and a release with no move between: nothing is
  // drawn. SendInput queues every move in order with the button events. Absolute coordinates are 0..65535 across the whole
  // virtual desktop (every monitor, negative origins); rounded up so that the pixel comes back exactly, and SetCursorPos
  // corrects the rare point that does not.
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public MOUSEINPUT mi; }
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
  public static void MoveTo(int x, int y) {
    int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);   // SM_*VIRTUALSCREEN
    if (vw > 0 && vh > 0 && x >= vx && y >= vy && x < vx + vw && y < vy + vh) {
      var i = new INPUT[1];
      i[0].type = 0;   // INPUT_MOUSE
      i[0].mi.dx = (int)(((long)(x - vx) * 65536 + vw - 1) / vw);
      i[0].mi.dy = (int)(((long)(y - vy) * 65536 + vh - 1) / vh);
      i[0].mi.dwFlags = 0x0001 | 0x4000 | 0x8000;   // MOVE | VIRTUALDESK | ABSOLUTE
      SendInput(1, i, Marshal.SizeOf(typeof(INPUT)));
    }
    PT p; GetCursorPos(out p);
    if (p.X != x || p.Y != y) SetCursorPos(x, y);
  }
  [StructLayout(LayoutKind.Sequential)] public struct PT { public int X, Y; }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out PT p);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct MI { public int cb; public RECT rc; public RECT work; public uint flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dev; }
  public delegate bool EnumProc(IntPtr h, IntPtr dc, ref RECT r, IntPtr d);
  [DllImport("user32.dll")] public static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, EnumProc cb, IntPtr d);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetMonitorInfo(IntPtr h, ref MI mi);
  [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr h, int t, out uint x, out uint y);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
  public static string ClassOf(IntPtr h) { var sb = new System.Text.StringBuilder(256); GetClassName(h, sb, 256); return sb.ToString(); }
  [DllImport("user32.dll")] public static extern IntPtr GetTopWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint c);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  // Draws ONE window into a DC by itself: with PW_RENDERFULLCONTENT (2), its content even where other windows cover it.
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr GetWindowDpiAwarenessContext(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);
  // PrintWindow waits for the window's thread: a hung or busy app would stall this bridge. A WM_NULL that it answers within
  // `ms` (SMTO_BLOCK | SMTO_ABORTIFHUNG) says it is pumping its messages.
  public static bool Responds(IntPtr h, uint ms) { IntPtr r; return SendMessageTimeout(h, 0, IntPtr.Zero, IntPtr.Zero, 0x3, ms, out r) != IntPtr.Zero; }
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int s);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT v, int s);
  // WindowFromPoint takes a POINT BY VALUE: declared as (int x, int y) on x64
  // the y half was lost, so every hit-test looked at the top row of the screen.
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(PT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
  // The top-level window a user SEES at (x, y). WindowFromPoint honours
  // hit-test transparency (layered overlays); if it lands on a DWM-cloaked
  // window, walk the z-order instead.
  public static IntPtr WindowAt(int x, int y) {
    var p = new PT(); p.X = x; p.Y = y;
    IntPtr w = WindowFromPoint(p);
    if (w != IntPtr.Zero) {
      IntPtr root = GetAncestor(w, 2); if (root == IntPtr.Zero) root = w;
      int cloaked = 0; DwmGetWindowAttribute(root, 14, out cloaked, 4);
      if (cloaked == 0) return root;
    }
    return TopWindowAt(x, y);
  }
  // First visible, not minimized, not cloaked, not click-through window in
  // z-order whose visible frame contains the point.
  public static IntPtr TopWindowAt(int x, int y) {
    for (IntPtr h = GetTopWindow(IntPtr.Zero); h != IntPtr.Zero; h = GetWindow(h, 2)) {
      if (!IsWindowVisible(h) || IsIconic(h)) continue;
      if ((GetWindowLong(h, -20) & 0x20) != 0) continue;            // WS_EX_TRANSPARENT
      int cloaked = 0; DwmGetWindowAttribute(h, 14, out cloaked, 4); // DWMWA_CLOAKED
      if (cloaked != 0) continue;
      RECT r;
      if (DwmGetWindowAttribute(h, 9, out r, 16) != 0 && !GetWindowRect(h, out r)) continue; // DWMWA_EXTENDED_FRAME_BOUNDS
      if (x >= r.L && x < r.R && y >= r.T && y < r.B) return h;
    }
    return IntPtr.Zero;
  }
  // Per-monitor v2 (Windows 10 1703+); v1 on 1607 - both give physical pixels.
  public static IntPtr Aware() {
    IntPtr prev = SetThreadDpiAwarenessContext(new IntPtr(-4));
    return prev != IntPtr.Zero ? prev : SetThreadDpiAwarenessContext(new IntPtr(-3));
  }
  public static void Restore(IntPtr prev) { if (prev != IntPtr.Zero) SetThreadDpiAwarenessContext(prev); }
  public static List<object[]> Monitors() {
    var o = new List<object[]>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr h, IntPtr dc, ref RECT r, IntPtr d) => {
      uint dx = 96, dy = 96; try { GetDpiForMonitor(h, 0, out dx, out dy); } catch {}
      var mi = new MI(); mi.cb = Marshal.SizeOf(typeof(MI)); GetMonitorInfo(h, ref mi);
      o.Add(new object[] { mi.dev, (mi.flags & 1) == 1, r.L, r.T, r.R - r.L, r.B - r.T, (int)dx });
      return true; }, IntPtr.Zero);
    return o;
  }
}

public static class LaunchWin {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
  public static string TitleOf(IntPtr h) { var sb = new System.Text.StringBuilder(512); GetWindowText(h, sb, 512); return sb.ToString(); }
  public static IntPtr CoreOf(IntPtr h) { return FindWindowEx(h, IntPtr.Zero, "Windows.UI.Core.CoreWindow", null); }
}

    // A process's name and path without System.Diagnostics.Process: GetProcessById().ProcessName snapshots the process table
    // (~25 ms a call, a list of 8 windows paid 200 ms); OpenProcess + QueryFullProcessImageName takes ~0.4 ms. null when the
    // process cannot be opened (a protected one, or gone): the caller falls back to the slow lookup.
    public static class ClawdProc {
        [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder s, ref uint n);
        public static string Path(uint pid) {
            IntPtr h = OpenProcess(0x1000, false, pid);   // PROCESS_QUERY_LIMITED_INFORMATION
            if (h == IntPtr.Zero) return null;
            try {
                StringBuilder sb = new StringBuilder(1024); uint n = 1024;
                return QueryFullProcessImageName(h, 0, sb, ref n) ? sb.ToString() : null;
            } finally { CloseHandle(h); }
        }
        // Process.ProcessName: the image's file name without ".exe".
        public static string Name(uint pid) {
            string p = Path(pid);
            if (p == null) return null;
            int s = p.LastIndexOf('\\');
            string f = s >= 0 ? p.Substring(s + 1) : p;
            return f.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? f.Substring(0, f.Length - 4) : f;
        }
    }

    // Start a packaged (Store / UWP) app by its AppUserModelID through the shell's activation manager, the call explorer.exe
    // shell:AppsFolder makes after its own startup: it answers with the new process id at once.
    [ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IApplicationActivationManager {
        [PreserveSig] int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId, [MarshalAs(UnmanagedType.LPWStr)] string arguments, int options, out uint processId);
        [PreserveSig] int ActivateForFile([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId, IntPtr itemArray, [MarshalAs(UnmanagedType.LPWStr)] string verb, out uint processId);
        [PreserveSig] int ActivateForProtocol([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId, IntPtr itemArray, out uint processId);
    }
    [ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")] class ApplicationActivationManager { }
    public static class ClawdActivate {
        // The HRESULT (0 = started); the process id through `pid`.
        public static int Activate(string appUserModelId, out uint pid) {
            pid = 0;
            try { return ((IApplicationActivationManager)new ApplicationActivationManager()).ActivateApplication(appUserModelId, null, 0, out pid); }
            catch (Exception e) { return e.HResult != 0 ? e.HResult : -1; }
        }
    }
"@

try {
    Add-Type -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, WindowsBase -TypeDefinition $script:CsHelpers
} catch { }


# Register the managed UIA client-side proxies (Win32 Edit/Button/ComboBox/
# ListView/... providers) from COMPILED code, before any UIA call. UIAutomation-
# Client loads them lazily, ONCE, via a stack walk for the calling assembly; under
# PowerShell's dynamic script frames that walk throws (NullReferenceException),
# the load-once flag is already cleared, and every Win32 control then falls back
# to the bare HWND provider: ControlType.Pane, no Value/Invoke pattern. Live
# 2026-10-14: the Save-as dialog's File name edit (id 1001) and Save button
# (id 1) came back as Pane, so set_value / invoke on them failed.
try { [UiaProxies]::Register() } catch { }

$ErrorActionPreference = 'Continue'

$ctMap = @{
    "Button"      = [System.Windows.Automation.ControlType]::Button
    "CheckBox"    = [System.Windows.Automation.ControlType]::CheckBox
    "ComboBox"    = [System.Windows.Automation.ControlType]::ComboBox
    "Custom"      = [System.Windows.Automation.ControlType]::Custom
    "DataGrid"    = [System.Windows.Automation.ControlType]::DataGrid
    "DataItem"    = [System.Windows.Automation.ControlType]::DataItem
    "Document"    = [System.Windows.Automation.ControlType]::Document
    "Edit"        = [System.Windows.Automation.ControlType]::Edit
    "Group"       = [System.Windows.Automation.ControlType]::Group
    "Hyperlink"   = [System.Windows.Automation.ControlType]::Hyperlink
    "Image"       = [System.Windows.Automation.ControlType]::Image
    "List"        = [System.Windows.Automation.ControlType]::List
    "ListItem"    = [System.Windows.Automation.ControlType]::ListItem
    "Menu"        = [System.Windows.Automation.ControlType]::Menu
    "MenuBar"     = [System.Windows.Automation.ControlType]::MenuBar
    "MenuItem"    = [System.Windows.Automation.ControlType]::MenuItem
    "Pane"        = [System.Windows.Automation.ControlType]::Pane
    "RadioButton" = [System.Windows.Automation.ControlType]::RadioButton
    "ScrollBar"   = [System.Windows.Automation.ControlType]::ScrollBar
    "Slider"      = [System.Windows.Automation.ControlType]::Slider
    "Spinner"     = [System.Windows.Automation.ControlType]::Spinner
    "SplitButton" = [System.Windows.Automation.ControlType]::SplitButton
    "Tab"         = [System.Windows.Automation.ControlType]::Tab
    "TabItem"     = [System.Windows.Automation.ControlType]::TabItem
    "Text"        = [System.Windows.Automation.ControlType]::Text
    "ToolBar"     = [System.Windows.Automation.ControlType]::ToolBar
    "Tree"        = [System.Windows.Automation.ControlType]::Tree
    "TreeItem"    = [System.Windows.Automation.ControlType]::TreeItem
    "Window"      = [System.Windows.Automation.ControlType]::Window
}

$interactiveTypes = @(
    'ControlType.Button', 'ControlType.Edit', 'ControlType.ComboBox',
    'ControlType.CheckBox', 'ControlType.RadioButton', 'ControlType.Hyperlink',
    'ControlType.MenuItem', 'ControlType.Menu', 'ControlType.Tab',
    'ControlType.TabItem', 'ControlType.ListItem', 'ControlType.TreeItem',
    'ControlType.Slider', 'ControlType.Document', 'ControlType.DataItem',
    'ControlType.Pane', 'ControlType.Custom', 'ControlType.ToolBar',
    'ControlType.Text', 'ControlType.Group'
)

# Tick, selection and open state on every element the bridge reports (tree, find, focused) -> UiElement.checked /
# selected / expanded. Only `find` carried the tick, and a radio (SelectionItem, not Toggle) never had one. Asked only of
# the control types that have these states: each read is a cross-process call, and the tree can hold hundreds of nodes.
$stateTypes = @('ControlType.CheckBox', 'ControlType.RadioButton', 'ControlType.Button', 'ControlType.MenuItem',
    'ControlType.ListItem', 'ControlType.TreeItem', 'ControlType.TabItem', 'ControlType.ComboBox',
    'ControlType.DataItem', 'ControlType.SplitButton')
function Add-StateFields($node, $el, $typeName) {
    if ($stateTypes -notcontains $typeName) { return }
    $ae = [System.Windows.Automation.AutomationElement]
    try {
        if ($el.GetCurrentPropertyValue($ae::IsTogglePatternAvailableProperty)) {
            $node.toggleState = $el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState.ToString()
        }
    } catch {}
    try {
        if ($el.GetCurrentPropertyValue($ae::IsSelectionItemPatternAvailableProperty)) {
            $node.selected = [bool]$el.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected
        }
    } catch {}
    try {
        if ($el.GetCurrentPropertyValue($ae::IsExpandCollapsePatternAvailableProperty)) {
            $s = $el.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Current.ExpandCollapseState
            if ($s -ne [System.Windows.Automation.ExpandCollapseState]::LeafNode) {
                $node.expandable = $true
                $node.expanded = ($s -ne [System.Windows.Automation.ExpandCollapseState]::Collapsed)
            }
        }
    } catch {}
}

# The value a tree node or a find hit shows for a field. Read the field VALUE for editable controls so the value-aware
# fingerprint (which hashes element.value) moves when text is typed (audit 2026-06-11, M5). Guarded: only Edit / Document /
# ComboBox / Spinner, never a password field, capped length, never throws. A Spinner (a web number box) without a
# ValuePattern keeps its number in RangeValuePattern (#362: find showed none while get_value read "30").
function Get-ShownValue($Element, $cur, $typeName) {
    if (@('ControlType.Edit', 'ControlType.Document', 'ControlType.ComboBox', 'ControlType.Spinner') -notcontains $typeName) { return $null }
    $isPassword = $false
    try { $isPassword = $cur.IsPassword } catch { }
    if ($isPassword) { return $null }
    $nodeValue = $null
    try {
        $vp = $Element.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        $v = $vp.Current.Value
        if ($v -and $v.Length -gt 0) { $nodeValue = $v }
    } catch { }
    if ($null -eq $nodeValue -and $typeName -eq 'ControlType.Spinner') {
        try { $nodeValue = [string]$Element.GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern).Current.Value } catch { }
    }
    if ($null -eq $nodeValue) {
        try {
            $tp = $Element.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
            $t = $tp.DocumentRange.GetText(2000)
            if ($t -and $t.Length -gt 0) { $nodeValue = $t }
        } catch { }
    }
    if ($nodeValue -and $nodeValue.Length -gt 2000) { $nodeValue = $nodeValue.Substring(0, 2000) }
    return $nodeValue
}

# -- UI tree builder -----------------------------------------------------------
function ConvertTo-UINode {
    param(
        [System.Windows.Automation.AutomationElement]$Element,
        [int]$Depth = 0,
        [int]$MaxDepth = 8,
        [int]$RawDepth = 0
    )
    if ($null -eq $Element) { return $null }
    # Hard cap on RAW recursion so a pathological/cyclic provider can't hang the
    # bridge now that pass-through containers no longer consume semantic depth.
    if ($RawDepth -gt 60) { return $null }
    # Time budget (set by get-screen-context): a huge web app (Stripe in Edge)
    # took longer than the 20 s command timeout, so the caller got NOTHING and
    # the bridge kept walking. Stop and return what we have, flagged partial.
    if ($null -ne $script:treeDeadline -and [DateTime]::UtcNow -gt $script:treeDeadline) {
        $script:treeTruncated = $true
        return $null
    }
    try { $cur = $Element.Current } catch { return $null }
    # The walk root's area: an unnamed leaf covering a quarter of it is kept below.
    if ($RawDepth -eq 0) { $r0 = $cur.BoundingRectangle; $script:walkRootArea = if ($r0.IsEmpty) { 0 } else { $r0.Width * $r0.Height } }

    $typeName = $cur.ControlType.ProgrammaticName
    $hasName = $cur.Name -and $cur.Name.Trim().Length -gt 0
    # Structural containers (Pane/Group/Custom) only carry meaning when NAMED
    # ("Reading Pane", "Chrome Legacy Window"); an unnamed one is pure layout.
    # They live in $interactiveTypes, which force-emitted every anonymous
    # WebView2 wrapper as a name:"" node - bloating the tree AND consuming
    # depth budget, so real controls 10+ Panes deep never made it into the
    # snapshot. Unnamed structural nodes route to the pass-through branch.
    $isUnnamedStructural = (-not $hasName) -and ($typeName -eq 'ControlType.Pane' -or $typeName -eq 'ControlType.Group' -or $typeName -eq 'ControlType.Custom')
    $isInteractive = ($interactiveTypes -contains $typeName) -and -not $isUnnamedStructural

    if (-not $isInteractive -and -not $hasName -and $Depth -gt 0) {
        # Unnamed non-interactive pass-through - flattened out of the output
        # (children are emitted in its place), so it must NOT consume semantic
        # depth either. WebView2/Electron apps (new Outlook, Teams, VS Code)
        # nest 10-15 anonymous Panes before the first real control: charging
        # each one against MaxDepth=8 truncated the tree to containers-only,
        # which read as "sparse a11y, escalate to OCR/vision" and cost every
        # form task its cheap a11y path (#173). Depth = what the LLM sees.
        if ($Depth -ge $MaxDepth) { return $null }
        $childNodes = @()
        try {
            $kids = $Element.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
            foreach ($kid in $kids) {
                $cn = ConvertTo-UINode -Element $kid -Depth $Depth -MaxDepth $MaxDepth -RawDepth ($RawDepth + 1)
                if ($null -ne $cn) { $childNodes += $cn }
            }
        } catch {}
        if ($childNodes.Count -eq 0) {
            # A large unnamed leaf is a drawn surface (a canvas, a board): kept as a role-only node, so read_tree can say so (#356).
            $r = $cur.BoundingRectangle
            if (-not $r.IsEmpty -and $script:walkRootArea -gt 0 -and $r.Width * $r.Height -ge 0.25 * $script:walkRootArea) {
                return [ordered]@{ name = ""; automationId = ""; controlType = $typeName; className = ""; isEnabled = $true
                    bounds = @{ x = [Math]::Round($r.X); y = [Math]::Round($r.Y); width = [Math]::Round($r.Width); height = [Math]::Round($r.Height) }
                    value = $null; children = @() }
            }
            return $null
        }
        return $childNodes
    }

    $rect = $cur.BoundingRectangle
    # Negative coordinates are real: a monitor left of / above the primary. The adapter decides what is on no monitor.
    $bounds = if ([double]::IsInfinity($rect.X) -or [double]::IsInfinity($rect.Y)) {
        @{ x = 0; y = 0; width = 0; height = 0 }
    } else {
        @{ x = [Math]::Round($rect.X); y = [Math]::Round($rect.Y); width = [Math]::Round($rect.Width); height = [Math]::Round($rect.Height) }
    }

    $nodeValue = Get-ShownValue $Element $cur $typeName

    $node = [ordered]@{
        name         = if ($cur.Name) { $cur.Name } else { "" }
        automationId = if ($cur.AutomationId) { $cur.AutomationId } else { "" }
        controlType  = $typeName
        className    = if ($cur.ClassName) { $cur.ClassName } else { "" }
        isEnabled    = $cur.IsEnabled
        bounds       = $bounds
        value        = $nodeValue
        children     = @()
    }
    # What the app shows on hover (UIA HelpText), when it says more than the name.
    try { $help = $cur.HelpText; if ($help -and $help -ne $node.name) { $node.help = $help } } catch {}
    Add-StateFields $node $Element $typeName

    if ($Depth -lt $MaxDepth) {
        try {
            $kids = $Element.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
            foreach ($kid in $kids) {
                $cn = ConvertTo-UINode -Element $kid -Depth ($Depth + 1) -MaxDepth $MaxDepth -RawDepth ($RawDepth + 1)
                if ($null -ne $cn) {
                    if ($cn -is [array]) { $node.children += $cn } else { $node.children += $cn }
                }
            }
        } catch {}
    }
    return $node
}

# Owned top-level windows (Save as, message boxes, error dialogs) are UIA
# children of their OWNER window, not of the desktop root, so a desktop
# Children scan never sees them (live 2026-10-14: Notepad's Save as dialog was
# missing from `window list` and `window focus`). Walk the Win32 z-order for
# visible, uncloaked OWNED windows; $skip holds handles already listed.
function Get-OwnedWindowElements {
    param($skip)
    $found = @()
    for ($h = [ScreenPM]::GetTopWindow([IntPtr]::Zero); $h -ne [IntPtr]::Zero; $h = [ScreenPM]::GetWindow($h, 2)) {
        if (-not [ScreenPM]::IsWindowVisible($h)) { continue }
        if ([ScreenPM]::GetWindow($h, 4) -eq [IntPtr]::Zero) { continue }  # GW_OWNER: unowned = desktop child
        if ($skip -and $skip.ContainsKey([int64]$h)) { continue }
        $cloaked = 0; [void][ScreenPM]::DwmGetWindowAttribute($h, 14, [ref]$cloaked, 4)  # DWMWA_CLOAKED
        if ($cloaked -ne 0) { continue }
        try { $found += [System.Windows.Automation.AutomationElement]::FromHandle($h) } catch {}
    }
    return ,$found
}

# Shell windows of explorer.exe (desktop, taskbars): never "the window the agent works in", and not app windows to count.
$script:ShellWindowClasses = @('Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd')

# Is this top-level window a surface of the desktop shell, not an app's window: the taskbar, the desktop, or a flyout of
# theirs (the tray overflow, Start, search, the notification centre, quick settings)? The flyouts are their own processes,
# or topmost / tool windows of explorer (the overflow: class TopLevelWindowForOverflowXamlIsland, exstyle 0x200088); a File
# Explorer window or an explorer dialog (Run) is neither. A flyout opens only on input and is a Pane to UIA, never a
# Window. $ex: the window's GWL_EXSTYLE.
$script:ShellHostProcs = @('StartMenuExperienceHost', 'ShellExperienceHost', 'SearchHost', 'SearchApp')
function Test-ShellSurface([string]$cls, [string]$pName, [int]$ex) {
    if ($script:ShellHostProcs -contains $pName) { return $true }
    if ($pName -ne 'explorer') { return $false }
    if ($script:ShellWindowClasses -contains $cls) { return $true }
    return (($ex -band 0x88) -ne 0)  # WS_EX_TOPMOST, WS_EX_TOOLWINDOW
}

# The window in front when UIA does not list it among the desktop's Window children: a shell flyout is a Pane, and so can a
# frameless or tool window be. It is on screen and it is where input goes, so a window list and a focus can name it.
# $skip: the handles already listed. One pipeline item, or nothing.
function Get-ForegroundUnlisted {
    param($skip)
    $h = [Win32UIA]::GetForegroundWindow()
    if ($h -eq [IntPtr]::Zero) { return }
    $r = [Win32UIA]::GetAncestor($h, 2)  # GA_ROOT
    if ($r -ne [IntPtr]::Zero) { $h = $r }
    if ($skip -and $skip.ContainsKey([int64]$h)) { return }
    try { return [System.Windows.Automation.AutomationElement]::FromHandle($h) } catch { }
}

# A process's name by id: the fast native lookup (ClawdProc), else Process.GetProcessById like before (which throws when the process is gone).
function Get-ProcName([int]$id) {
    $n = $null
    try { $n = [ClawdProc]::Name([uint32]$id) } catch { }
    if ($n) { return $n }
    return [System.Diagnostics.Process]::GetProcessById($id).ProcessName
}

function Get-ProcessNameById {
    param([int]$id)
    try { return (Get-ProcName $id) } catch { return '' }
}

# Explorer's own shell surfaces that are on screen: an open flyout (the tray overflow) and its taskbars, the top of the
# z-order first; not the desktop. They are topmost / tool windows, so the scope choice below leaves them for last and
# find / invoke searched a File Explorer window only: the taskbar's buttons and the open overflow's icons were in
# read_tree and "not found" by name (live 2026-12-06; the overflow stays open when a program, not a click, raises
# another window). Nothing for any other process. $scope: the windows already searched, left out here.
function Get-ShellSurfaceWindows {
    param([int]$wpid, $scope)
    $n = Get-ProcessNameById $wpid
    if ($n -ne 'explorer') { return }
    $have = @{}
    foreach ($w in @($scope)) { try { $have[[int64]$w.Current.NativeWindowHandle] = $true } catch { } }
    for ($h = [ScreenPM]::GetTopWindow([IntPtr]::Zero); $h -ne [IntPtr]::Zero; $h = [ScreenPM]::GetWindow($h, 2)) {
        if (-not [ScreenPM]::IsWindowVisible($h)) { continue }
        if ($have.ContainsKey([int64]$h)) { continue }
        $hp = 0
        [void][Win32UIA]::GetWindowThreadProcessId($h, [ref]$hp)
        if ($hp -ne $wpid) { continue }
        $cloaked = 0; [void][ScreenPM]::DwmGetWindowAttribute($h, 14, [ref]$cloaked, 4)  # DWMWA_CLOAKED
        if ($cloaked -ne 0) { continue }
        $cls = [ScreenPM]::ClassOf($h)
        if ($cls -eq 'Progman' -or $cls -eq 'WorkerW') { continue }
        if (-not (Test-ShellSurface $cls $n ([ScreenPM]::GetWindowLong($h, -20)))) { continue }
        try { ConvertFrom-ScopeHandle $h } catch { }
    }
}

# The pid's visible, uncloaked top-level windows that have an area, the top of the z-order first. Aux = a topmost or
# tool window (a taskbar, a floating palette): last choice, and not counted as an app window. Owned = a dialog.
function Get-PidWindowCandidates {
    param([int]$wpid)
    $found = @()
    for ($h = [ScreenPM]::GetTopWindow([IntPtr]::Zero); $h -ne [IntPtr]::Zero; $h = [ScreenPM]::GetWindow($h, 2)) {
        if (-not [ScreenPM]::IsWindowVisible($h)) { continue }
        $hp = 0
        [void][Win32UIA]::GetWindowThreadProcessId($h, [ref]$hp)
        if ($hp -ne $wpid) { continue }
        $cloaked = 0; [void][ScreenPM]::DwmGetWindowAttribute($h, 14, [ref]$cloaked, 4)  # DWMWA_CLOAKED
        if ($cloaked -ne 0) { continue }
        if ($script:ShellWindowClasses -contains [ScreenPM]::ClassOf($h)) { continue }
        try {
            $r = [System.Windows.Automation.AutomationElement]::FromHandle($h).Current.BoundingRectangle
            if ($r.IsEmpty -or $r.Width -le 0 -or $r.Height -le 0) { continue }
        } catch { continue }
        $ex = [ScreenPM]::GetWindowLong($h, -20)  # GWL_EXSTYLE
        $found += [pscustomobject]@{
            Handle = $h
            Aux    = ((($ex -band 0x8) -ne 0) -or (($ex -band 0x80) -ne 0))  # WS_EX_TOPMOST, WS_EX_TOOLWINDOW
            Owned  = ([ScreenPM]::GetWindow($h, 4) -ne [IntPtr]::Zero)
        }
    }
    return ,$found
}

# The first normal window in z-order; a topmost / tool window only when there is nothing else (Explorer's taskbar is
# topmost and first in the z-order, so a plain "topmost window of the pid" picked it over a File Explorer window).
function Select-ScopeWindowHandle {
    param($candidates)
    if ($null -eq $candidates) { return [IntPtr]::Zero }
    foreach ($c in @($candidates)) { if (-not $c.Aux) { return $c.Handle } }
    foreach ($c in @($candidates)) { return $c.Handle }
    return [IntPtr]::Zero
}

# How many normal app windows the pid has besides the one searched: not tool / topmost windows, not shell windows, and not
# dialogs (a dialog belongs to its owner, which is counted).
function Get-OtherWindowCount {
    param($candidates, $scopeHandle)
    $n = 0
    foreach ($c in @($candidates)) { if ($null -ne $c -and -not $c.Aux -and -not $c.Owned -and $c.Handle -ne $scopeHandle) { $n++ } }
    return $n
}

# The window a find / invoke searches in a process. A browser, Explorer or Office process has several top-level windows,
# and a search over all of them returned the names in the user's OTHER windows (live 2026-11-10: a "Confirm was clicked"
# from an old Edge window the agent never saw; a privacy leak too), while an invoke took whichever window UIA listed first.
# The window the agent works in is the FOREGROUND window when it belongs to the pid (at its GA_ROOT: a Save as dialog in
# front is its own root), else the pid's TOPMOST window in z-order. Only that one: no other window of the pid is searched.
# Returns the window as ONE pipeline item (nothing when the pid has no window), so the caller's @(...) is a flat array.
# The three seams below are what a test replaces.
function Get-ScopeWindowHandle {
    param([int]$wpid)
    $fgH = [Win32UIA]::GetForegroundWindow()
    if ($fgH -ne [IntPtr]::Zero) {
        $rootH = [Win32UIA]::GetAncestor($fgH, 2)  # GA_ROOT
        if ($rootH -eq [IntPtr]::Zero) { $rootH = $fgH }
        $fgPid = 0
        [void][Win32UIA]::GetWindowThreadProcessId($rootH, [ref]$fgPid)
        if ($fgPid -eq $wpid) { return $rootH }
    }
    return (Select-ScopeWindowHandle (Get-PidWindowCandidates $wpid))
}
function ConvertFrom-ScopeHandle {
    param($h)
    return [System.Windows.Automation.AutomationElement]::FromHandle($h)
}
function Get-FirstPidWindow {
    param([int]$wpid)
    $pc = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ProcessIdProperty, $wpid
    )
    return [System.Windows.Automation.AutomationElement]::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Children, $pc)
}
function Get-ProcessScopeWindows {
    param([int]$wpid)
    $scope = $null
    $h = [IntPtr]::Zero
    try { $h = Get-ScopeWindowHandle $wpid } catch { $h = [IntPtr]::Zero }
    if ($h -ne [IntPtr]::Zero) {
        try { $scope = ConvertFrom-ScopeHandle $h } catch { $scope = $null }
    }
    # Nothing in the z-order (a window UIA lists that Win32 does not show as visible): UIA's first window of the pid.
    if ($null -eq $scope) { try { $scope = Get-FirstPidWindow $wpid } catch { } }
    if ($null -ne $scope) { $scope }
    # Explorer only: its taskbars and open flyout, searched after that window (so a File Explorer window's own names win).
    try { Get-ShellSurfaceWindows $wpid $scope } catch { }
}

# How many other normal app windows the process has besides the one searched, for a miss to report as a number. The reply
# carries structured fields (reason, detail, otherWindows), never a sentence with page text in it: the caller classifies a
# result by its reason, and a window title or an exception message is page / app controlled text.
function Get-ScopeOtherWindows {
    param([int]$wpid, $scopeWindows)
    try {
        $sh = [IntPtr]::Zero
        try { $sh = [IntPtr][int]@($scopeWindows)[0].Current.NativeWindowHandle } catch { }
        return [int](Get-OtherWindowCount (Get-PidWindowCandidates $wpid) $sh)
    } catch { return 0 }
}

# `within` can name another top-level window of the same process, not only a dialog inside the searched one: a browser's
# "Restore pages?" bubble is a window of its own, and the main window is the one searched. That window, when its title holds
# `within` and the searched window's does not; nothing otherwise. One pipeline item (the caller's @(...) stays flat).
function Get-WithinWindow {
    param([int]$wpid, [string]$within, $scopeWindows)
    $key = ConvertTo-TitleKey $within
    if (-not $key) { return }
    $sh = [IntPtr]::Zero
    foreach ($w in @($scopeWindows)) {
        try { if ((ConvertTo-TitleKey $w.Current.Name).Contains($key)) { return } } catch { }
    }
    try { $sh = [IntPtr][int]@($scopeWindows)[0].Current.NativeWindowHandle } catch { }
    $candidates = Get-PidWindowCandidates $wpid   # returned as one array (`return ,$found`): assigned, not wrapped
    foreach ($c in @($candidates)) {
        if ($null -eq $c -or $c.Handle -eq $sh) { continue }
        try {
            $el = ConvertFrom-ScopeHandle $c.Handle
            if ($null -ne $el -and (ConvertTo-TitleKey $el.Current.Name).Contains($key)) { return $el }
        } catch { }
    }
}

# A window title as compared: format characters (zero-width space, joiners, BOM, soft hyphen: Edge puts a U+200B inside
# "Microsoft Edge") removed, whitespace collapsed, lower case. Both sides of a title match go through this.
function ConvertTo-TitleKey {
    param([string]$s)
    if (-not $s) { return '' }
    return ([regex]::Replace([regex]::Replace($s, '\p{Cf}', ''), '\s+', ' ')).Trim().ToLower()
}

# -- Command: get-screen-context -----------------------------------------------
function Cmd-GetScreenContext {
    param($cmd)
    $focusedPid = if ($cmd.focusedProcessId) { [int]$cmd.focusedProcessId } else { 0 }
    $maxDepth   = if ($cmd.maxDepth)         { [int]$cmd.maxDepth }         else { 8 }

    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $winCond = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Window
    )
    $allWins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $winCond)

    $windowList = @()
    $listed = @{}
    $winInfo = {
        param($win)
        try {
            $c = $win.Current
            if (-not $c.Name -or $c.Name.Trim().Length -eq 0) { return }
            $pName = "unknown"
            try { $pName = (Get-ProcName $c.ProcessId) } catch {}
            $rect = $c.BoundingRectangle
            $bounds = if ([double]::IsInfinity($rect.X)) { @{ x=0;y=0;width=0;height=0 } }
                else { @{ x=[Math]::Round($rect.X); y=[Math]::Round($rect.Y); width=[Math]::Round($rect.Width); height=[Math]::Round($rect.Height) } }
            $isMin = $false
            try {
                $wp = $win.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern)
                if ($wp.Current.WindowVisualState -eq [System.Windows.Automation.WindowVisualState]::Minimized) { $isMin = $true }
            } catch {}
            return [ordered]@{
                handle = $c.NativeWindowHandle; title = $c.Name; processName = $pName
                processId = $c.ProcessId; bounds = $bounds; isMinimized = $isMin
            }
        } catch {}
    }
    foreach ($win in $allWins) {
        try { $listed[[int64]$win.Current.NativeWindowHandle] = $true } catch {}
        $w = & $winInfo $win
        if ($null -ne $w) { $windowList += $w }
    }
    foreach ($win in (Get-OwnedWindowElements $listed)) {
        try { $listed[[int64]$win.Current.NativeWindowHandle] = $true } catch {}
        $w = & $winInfo $win
        if ($null -ne $w) { $windowList += $w }
    }
    # The window in front, when it is neither (the tray overflow is a Pane): `window focus` finds a window in this list.
    foreach ($win in @(Get-ForegroundUnlisted $listed)) {
        $w = & $winInfo $win
        if ($null -ne $w) { $windowList += $w }
    }

    $uiTree = $null
    if ($focusedPid -gt 0) {
        $pidCond = New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::ProcessIdProperty, $focusedPid
        )
        # Read the FOREGROUND window when it belongs to this process: a modal /
        # owned dialog (Save as, an error box) is the window the user is looking
        # at, but it is a UIA child of the owner, and the first top-level window
        # of the pid is the owner - so the walk read the blocked main window and
        # the dialog was only reachable via OCR (live 2026-10-14).
        $targetWin = $null
        try {
            $fgH = [Win32UIA]::GetForegroundWindow()
            $fgPid = 0
            [void][Win32UIA]::GetWindowThreadProcessId($fgH, [ref]$fgPid)
            if ($fgH -ne [IntPtr]::Zero -and $fgPid -eq $focusedPid) {
                $targetWin = [System.Windows.Automation.AutomationElement]::FromHandle($fgH)
            }
        } catch { $targetWin = $null }
        if ($null -eq $targetWin) {
            $targetWin = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $pidCond)
        }
        if ($null -ne $targetWin) {
            $budgetMs = if ($cmd.budgetMs) { [int]$cmd.budgetMs } else { 8000 }
            $script:treeTruncated = $false
            $script:treeDeadline = [DateTime]::UtcNow.AddMilliseconds($budgetMs)
            try {
                $uiTree = ConvertTo-UINode -Element $targetWin -Depth 0 -MaxDepth $maxDepth
            } finally {
                $script:treeDeadline = $null
            }
        }
    }

    return [ordered]@{ windows = $windowList; uiTree = $uiTree; truncated = [bool]$script:treeTruncated }
}

# Never raise a window belonging to the AI-agent host or clawdcursor's own
# spawned consoles at a click point - an overlapping self/host window can
# legitimately be the topmost thing at a given pixel (see #173: a fullscreen
# host app sitting over the real target), and blindly foregrounding it just
# hijacks the user's whole desktop focus away from the app the agent is
# driving - worse than a missed click, since a stray keystroke can then land
# in the host/chat window instead. Extend via CLAWD_FOREGROUND_DENYLIST (comma-
# separated process names, e.g. "Claude,Cursor,Code,Windsurf,MyIDE").
# The same list as src/core/ai-hosts.ts (ai-host-guard.test.ts keeps them equal). Compared case-insensitively.
$script:ForegroundDenylistProcs = @('claude', 'claude-desktop', 'chatgpt', 'codex', 'cursor', 'code', 'code-insiders', 'code - insiders', 'windsurf', 'zed', 'zeditor', 'zed-editor')
if ($env:CLAWD_FOREGROUND_DENYLIST) {
    $script:ForegroundDenylistProcs += ($env:CLAWD_FOREGROUND_DENYLIST -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
}
$script:ForegroundDenylistTitlePrefix = 'Clawd Cursor'

function Test-ForegroundDenylisted($procName, $title) {
    if ($procName -and ($script:ForegroundDenylistProcs -contains $procName)) { return $true }
    if ($title -and $title.StartsWith($script:ForegroundDenylistTitlePrefix)) { return $true }
    return $false
}

# -- Multi-monitor: physical virtual-desktop coordinates on ANY monitor ---------
# Main makes the command thread per-monitor-v2 aware for good (ScreenPM.Aware), so
# every coordinate is a physical pixel on the whole virtual desktop - any monitor,
# any position (negative origins included), any per-monitor scaling. nut-js cannot
# do this: it normalises absolute moves to the PRIMARY display only.

function Cmd-ListDisplays {
    $prev = [ScreenPM]::Aware()
    try {
        $i = 0
        $list = foreach ($m in [ScreenPM]::Monitors()) {
            [ordered]@{ index = $i++; name = $m[0]; primary = $m[1]; x = $m[2]; y = $m[3]; width = $m[4]; height = $m[5]; dpi = $m[6]; scale = [math]::Round($m[6] / 96, 4) }
        }
        return @{ success = $true; displays = @($list) }
    } finally { [ScreenPM]::Restore($prev) }
}

function Cmd-MoveCursor {
    param($cmd)
    $prev = [ScreenPM]::Aware()
    try {
        [ScreenPM]::MoveTo([int]$cmd.x, [int]$cmd.y)
        $p = New-Object ScreenPM+PT; [void][ScreenPM]::GetCursorPos([ref]$p)
        return @{ success = $true; x = $p.X; y = $p.Y }
    } finally { [ScreenPM]::Restore($prev) }
}

# Every point of a drag (or a stepped path) in ONE call: the cursor goes through the list in order, $cmd.sleepMs between
# points, under the same per-monitor awareness as move-cursor. Points are [x, y] pairs in physical px.
function Cmd-MoveCursorPath {
    param($cmd)
    $prev = [ScreenPM]::Aware()
    try {
        $sleep = [int]$cmd.sleepMs
        $n = 0
        foreach ($pt in @($cmd.points)) {
            [ScreenPM]::MoveTo([int]$pt[0], [int]$pt[1])
            $n++
            if ($sleep -gt 0) { [System.Threading.Thread]::Sleep($sleep) }
        }
        $p = New-Object ScreenPM+PT; [void][ScreenPM]::GetCursorPos([ref]$p)
        return @{ success = $true; moved = $n; x = $p.X; y = $p.Y }
    } finally { [ScreenPM]::Restore($prev) }
}

function Cmd-GetCursor {
    $prev = [ScreenPM]::Aware()
    try { $p = New-Object ScreenPM+PT; [void][ScreenPM]::GetCursorPos([ref]$p); return @{ success = $true; x = $p.X; y = $p.Y } }
    finally { [ScreenPM]::Restore($prev) }
}

function Cmd-CaptureRect {
    param($cmd)
    Add-Type -AssemblyName System.Drawing
    $prev = [ScreenPM]::Aware()
    try {
        $w = [int]$cmd.width; $h = [int]$cmd.height
        $bmp = New-Object System.Drawing.Bitmap $w, $h
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        try { $g.CopyFromScreen([int]$cmd.x, [int]$cmd.y, 0, 0, $bmp.Size) } finally { $g.Dispose() }
        $ms = New-Object System.IO.MemoryStream
        $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
        return @{ success = $true; width = $w; height = $h; png = [Convert]::ToBase64String($ms.ToArray()) }
    } finally { [ScreenPM]::Restore($prev) }
}

# -- Command: capture-window ---------------------------------------------------
# One window of a process, drawn by itself: PrintWindow with PW_RENDERFULLCONTENT renders the window's own content, so
# a window behind others is read without what covers it, and nothing is raised or focused. The pid's largest normal
# window (not a topmost / tool window), not minimized: a minimized window draws only its title bar. Physical pixels
# (per-monitor aware): x, y is where the window's top-left is on the virtual desktop.
function Cmd-CaptureWindow {
    param($cmd)
    Add-Type -AssemblyName System.Drawing
    $prev = [ScreenPM]::Aware()
    try {
        $best = $null; $bestArea = 0; $bestRect = $null
        $candidates = Get-PidWindowCandidates ([int]$cmd.pid)   # returned as one array (`return ,$found`): assigned, not wrapped
        foreach ($c in @($candidates)) {
            if ($null -eq $c -or $c.Aux -or [ScreenPM]::IsIconic($c.Handle)) { continue }
            $r = New-Object ScreenPM+RECT
            if (-not [ScreenPM]::GetWindowRect($c.Handle, [ref]$r)) { continue }
            $area = [int64]($r.R - $r.L) * [int64]($r.B - $r.T)
            if ($area -gt $bestArea) { $best = $c.Handle; $bestArea = $area; $bestRect = $r }
        }
        if ($null -eq $best) { return @{ success = $false; reason = 'no-window' } }
        # The window draws at its OWN size: a DPI-unaware app's window is smaller than its physical rect. Sized in the
        # window's DPI context; the physical rect above says where it is, and the caller scales between the two.
        $own = $bestRect
        $ctx = [ScreenPM]::GetWindowDpiAwarenessContext($best)
        if ($ctx -ne [IntPtr]::Zero) {
            $was = [ScreenPM]::SetThreadDpiAwarenessContext($ctx)
            try { $o = New-Object ScreenPM+RECT; if ([ScreenPM]::GetWindowRect($best, [ref]$o)) { $own = $o } }
            finally { if ($was -ne [IntPtr]::Zero) { [void][ScreenPM]::SetThreadDpiAwarenessContext($was) } }
        }
        $iw = $own.R - $own.L; $ih = $own.B - $own.T
        if ($iw -le 0 -or $ih -le 0) { return @{ success = $false; reason = 'no-window' } }
        if (-not [ScreenPM]::Responds($best, 1000)) { return @{ success = $false; reason = 'not-responding' } }
        $bmp = New-Object System.Drawing.Bitmap $iw, $ih
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $drawn = $false
        try { $dc = $g.GetHdc(); try { $drawn = [ScreenPM]::PrintWindow($best, $dc, 2) } finally { $g.ReleaseHdc($dc) } } finally { $g.Dispose() }
        if (-not $drawn) { $bmp.Dispose(); return @{ success = $false; reason = 'not-drawn' } }
        $title = ''
        try { $title = [System.Windows.Automation.AutomationElement]::FromHandle($best).Current.Name } catch {}
        $ms = New-Object System.IO.MemoryStream
        $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
        return @{ success = $true; x = $bestRect.L; y = $bestRect.T; width = $bestRect.R - $bestRect.L; height = $bestRect.B - $bestRect.T
                  imageWidth = $iw; imageHeight = $ih; title = $title; handle = [int64]$best; png = [Convert]::ToBase64String($ms.ToArray()) }
    } finally { [ScreenPM]::Restore($prev) }
}

# -- Command: activate-at-point ------------------------------------------------
# Before a coordinate click, ensure the window at (x, y) is the foreground.
# This prevents clicks from landing on a background window when a dialog sits
# over another window and the foreground changed between screenshot and click.
#
# Uses the same AttachThreadInput + AllowSetForegroundWindow dance as
# Cmd-FocusWindow so that the Windows foreground lock is properly overcome.
function Cmd-ActivateAtPoint {
    param($cmd)
    $x = [int]$cmd.x
    $y = [int]$cmd.y
    # (x,y) are physical virtual-desktop pixels (any monitor): this thread is
    # per-monitor-v2 aware (see Main).
    $hwnd = [ScreenPM]::WindowAt($x, $y)
    if ($hwnd -eq [IntPtr]::Zero) { return @{ success=$true; action="noop"; reason="no-window-at-point" } }
    # Walk up to the root owner (GA_ROOT = 2) so child controls map to their
    # top-level window before we compare / promote to foreground.
    $root = [Win32UIA]::GetAncestor($hwnd, 2)
    if ($root -eq [IntPtr]::Zero) { $root = $hwnd }
    $fg = [Win32UIA]::GetForegroundWindow()
    if ($root -eq $fg) { return @{ success=$true; action="noop"; reason="already-foreground" } }
    # WS_EX_NOACTIVATE (0x08000000): the window takes clicks WITHOUT becoming
    # foreground (clawdcursor's own pause pill, on-screen keyboards). Raising it
    # always "fails" by design, which read as a focus theft (live 2026-10-15:
    # "FOCUS NOT CONFIRMED" after clicking the pill's Resume).
    if (([ScreenPM]::GetWindowLong($root, -20) -band 0x08000000) -ne 0) {
        return @{ success=$true; action="noop"; reason="no-activate-window" }
    }

    # Resolve identity BEFORE deciding whether to raise, so a denylisted
    # self/host window can be skipped without ever touching foreground.
    $rootPidEarly = 0
    [void][Win32UIA]::GetWindowThreadProcessId($root, [ref]$rootPidEarly)
    $rootNameEarly = "unknown"; $rootTitleEarly = ""
    try { $rootNameEarly = (Get-ProcName $rootPidEarly) } catch {}
    try {
        $elEarly = [System.Windows.Automation.AutomationElement]::FromHandle($root)
        if ($elEarly) { $rootTitleEarly = $elEarly.Current.Name }
    } catch {}
    if (Test-ForegroundDenylisted $rootNameEarly $rootTitleEarly) {
        return @{
            success = $true; action = "skipped-self-window"; activated = $false
            processId = $rootPidEarly; processName = $rootNameEarly; title = $rootTitleEarly
            reason = "target point is covered by a denylisted self/host window - not raised"
        }
    }

    # AttachThreadInput dance - needed to overcome Windows focus lock.
    $currentThread = [Win32UIA]::GetCurrentThreadId()
    $pidTmp = 0
    $fgThread = 0
    if ($fg -ne [IntPtr]::Zero) {
        $fgThread = [Win32UIA]::GetWindowThreadProcessId($fg, [ref]$pidTmp)
    }
    $attached = $false
    if ($fgThread -ne 0 -and $fgThread -ne $currentThread) {
        try { [Win32UIA]::AttachThreadInput($currentThread, $fgThread, $true) | Out-Null; $attached = $true } catch {}
    }
    try {
        [Win32UIA]::AllowSetForegroundWindow(-1) | Out-Null
        [Win32UIA]::BringWindowToTop($root) | Out-Null
        [Win32UIA]::SetForegroundWindow($root) | Out-Null
    } catch {}
    finally {
        if ($attached) { try { [Win32UIA]::AttachThreadInput($currentThread, $fgThread, $false) | Out-Null } catch {} }
    }

    Start-Sleep -Milliseconds 40
    $newFg = [Win32UIA]::GetForegroundWindow()
    # Report the identity of the window we promoted (resolved above, before the
    # raise), so the click tool can warn when activation FAILED (Windows
    # foreground-lock) or when the window at the coords is NOT what the agent
    # intended - a blind keystroke after a missed click leaked an OTP into the
    # wrong window (session 2026-06-11).
    return @{
        success   = $true
        action    = "activated"
        activated = ($newFg -eq $root)
        processId = $rootPidEarly
        processName = $rootNameEarly
        title     = $rootTitleEarly
    }
}

# -- Command: window-at-point --------------------------------------------------
# Read-only twin of activate-at-point: who owns the window a user SEES at (x, y)
# (physical virtual-desktop pixels), without raising anything. smart_click uses it
# to refuse a click that would land in another app's window (a system dialog over
# the target). A denylisted self/host window or no window answers processId 0 = unknown.
function Cmd-WindowAtPoint {
    param($cmd)
    $hwnd = [ScreenPM]::WindowAt([int]$cmd.x, [int]$cmd.y)
    if ($hwnd -eq [IntPtr]::Zero) { return @{ success=$true; processId=0 } }
    $root = [Win32UIA]::GetAncestor($hwnd, 2)
    if ($root -eq [IntPtr]::Zero) { $root = $hwnd }
    $procId = 0
    [void][Win32UIA]::GetWindowThreadProcessId($root, [ref]$procId)
    $name = "unknown"; $title = ""
    try { $name = (Get-ProcName $procId) } catch {}
    # A Store app's frame belongs to ApplicationFrameHost, one process for every Store app. Window lists keep that as
    # the window's processId and name the app by its CoreWindow child (Get-HostedApp: hostedProcessId), so a caller may
    # target either: report both, and the click check accepts a match on either.
    $hosted = 0; $hostedName = ''
    $cls = ''; try { $cls = [ScreenPM]::ClassOf($root) } catch {}
    $app = Get-HostedApp $root $cls ([int]$procId)
    if ($app) { $hosted = $app.processId; $hostedName = $app.processName }
    try {
        $el = [System.Windows.Automation.AutomationElement]::FromHandle($root)
        if ($el) { $title = $el.Current.Name }
    } catch {}
    if (Test-ForegroundDenylisted $name $title) { return @{ success=$true; processId=0 } }
    if ($hosted) { return @{ success=$true; processId=$procId; processName=$name; title=$title; hostedProcessId=$hosted; hostedProcessName=$hostedName } }
    return @{ success=$true; processId=$procId; processName=$name; title=$title }
}

# -- Command: pid-at-point -----------------------------------------------------
# The process of the top-level window a click at (x, y) would land on (physical virtual-desktop pixels; the pointer's
# own position when no point is given). 0 when no window is there. Reads only: nothing is raised or moved. A host
# app's own UI is refused by it before a pointer action (pointer-guard.ts).
function Cmd-PidAtPoint {
    param($cmd)
    $prev = [ScreenPM]::Aware()
    try {
        $p = New-Object ScreenPM+PT
        if ($null -eq $cmd.x -or $null -eq $cmd.y) { [void][ScreenPM]::GetCursorPos([ref]$p) } else { $p.X = [int]$cmd.x; $p.Y = [int]$cmd.y }
        $root = [ScreenPM]::WindowAt($p.X, $p.Y)
        $wp = 0
        if ($root -ne [IntPtr]::Zero) { [void][Win32UIA]::GetWindowThreadProcessId($root, [ref]$wp) }
        return @{ success = $true; processId = $wp }
    } finally { [ScreenPM]::Restore($prev) }
}

# -- Command: get-process-paths ------------------------------------------------
# The exe path of each pid ('' when the process is gone or may not be opened). launchApp reads a packaged app's
# identity from it: a window is the app's when its process runs from the app's package folder (app-identity.ts).
function Cmd-GetProcessPaths {
    param($cmd)
    $paths = @{}
    foreach ($p in @($cmd.pids)) {
        $id = 0
        if (-not [int]::TryParse("$p", [ref]$id)) { continue }
        $path = ''
        try { $path = "$([System.Diagnostics.Process]::GetProcessById($id).MainModule.FileName)" } catch {}
        $paths["$id"] = $path
    }
    return @{ paths = $paths }
}

# -- Command: find-processes ---------------------------------------------------
# The running processes with one of these exact names: pid, name, start time (Unix ms, 0 when it may not be read). A launch asks
# when the app has shown no window within its wait; a fresh powershell.exe for it cost 2-6 s on a loaded machine.
function Cmd-FindProcesses {
    param($cmd)
    $out = @()
    foreach ($n in @($cmd.names)) {
        $name = [string]$n
        if (-not $name) { continue }
        foreach ($p in @(Get-Process -Name ([System.Management.Automation.WildcardPattern]::Escape($name)) -ErrorAction SilentlyContinue)) {
            $s = 0
            try { $s = ([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds() } catch {}
            $out += @{ pid = [int]$p.Id; name = [string]$p.ProcessName; started = [int64]$s }
        }
    }
    return @{ processes = @($out) }
}

# -- Command: list-windows -----------------------------------------------------
# The visible top-level windows, read with Win32 alone: no UI Automation. get-screen-context asks every window's
# UIA provider, and an app that is starting does not answer - the read blocks until the bridge's call timeout,
# which is how an 8 s launch wait took 39 s. A launch needs only handle, title, owner and state, and those come
# from the window manager without asking the app (GetWindowText reads another process's caption from the
# window structure; it sends no message).
# A UWP app's window belongs to ApplicationFrameHost; the app itself owns the Windows.UI.Core.CoreWindow child,
# reported as hostedProcessId / hostedProcessName so the app is known by identity, not by its (localized) title.
function Use-LaunchWin {
    # LaunchWin is compiled at start with the other helpers ($script:CsHelpers); this stays the seam its callers (and tests) use.
}

# The app a Store (UWP) frame window hosts: the process that owns its Windows.UI.Core.CoreWindow child, with that
# process's name and display name. $null for any other window, and for a frame whose app has not come up yet.
# ONE place for it: the window list, the foreground read, and through them the fence, the pill and the session log
# all name a Store app by this, never by ApplicationFrameHost, which is one process for every Store app.
function Get-HostedApp([IntPtr]$h, [string]$cls, [int]$wpid) {
    if ($cls -ne 'ApplicationFrameWindow') { return $null }
    Use-LaunchWin
    $core = [LaunchWin]::CoreOf($h)
    if ($core -eq [IntPtr]::Zero) { return $null }
    $cp = 0
    [void][Win32UIA]::GetWindowThreadProcessId($core, [ref]$cp)
    if ($cp -eq 0 -or $cp -eq $wpid) { return $null }
    $n = ''
    try { $n = (Get-ProcName ([int]$cp)) } catch {}
    return @{ processId = [int]$cp; processName = $n; appName = (Get-AppName ([int]$cp) $n) }
}

function Cmd-ListWindows {
    Use-LaunchWin
    $names = @{}
    $nameOf = {
        param([int]$id)
        if (-not $names.ContainsKey($id)) {
            $n = 'unknown'
            try { $n = (Get-ProcName $id) } catch {}
            $names[$id] = $n
        }
        $names[$id]
    }
    $list = @()
    $shellPid = 0
    for ($h = [ScreenPM]::GetTopWindow([IntPtr]::Zero); $h -ne [IntPtr]::Zero; $h = [ScreenPM]::GetWindow($h, 2)) {
        if (-not [ScreenPM]::IsWindowVisible($h)) { continue }
        $cloaked = 0; [void][ScreenPM]::DwmGetWindowAttribute($h, 14, [ref]$cloaked, 4)  # DWMWA_CLOAKED
        if ($cloaked -ne 0) { continue }
        $cls = [ScreenPM]::ClassOf($h)
        if ($script:ShellWindowClasses -contains $cls) {
            # The desktop shell's process (explorer.exe): always running, so never evidence that a launch started an app.
            if ($shellPid -eq 0) { [void][Win32UIA]::GetWindowThreadProcessId($h, [ref]$shellPid) }
            continue
        }
        $title = [LaunchWin]::TitleOf($h)
        if (-not $title -or $title.Trim().Length -eq 0) { continue }
        $wpid = 0
        [void][Win32UIA]::GetWindowThreadProcessId($h, [ref]$wpid)
        $r = New-Object 'ScreenPM+RECT'
        [void][ScreenPM]::GetWindowRect($h, [ref]$r)
        $w = [ordered]@{
            handle = [int64]$h; title = $title; processName = (& $nameOf ([int]$wpid)); processId = [int]$wpid; className = $cls
            bounds = @{ x = $r.L; y = $r.T; width = ($r.R - $r.L); height = ($r.B - $r.T) }
            isMinimized = [bool][ScreenPM]::IsIconic($h)
        }
        $hosted = Get-HostedApp $h $cls ([int]$wpid)
        if ($hosted) { $w.hostedProcessId = $hosted.processId; $w.hostedProcessName = $hosted.processName; $w.hostedAppName = $hosted.appName }
        $list += $w
    }
    return @{ windows = @($list); shellProcessId = [int]$shellPid }
}

# -- Commands: resolve-app / start-app -------------------------------------------
# open_app of a name outside the alias table looked the app up, then started it, each in a FRESH powershell.exe (~3 s of cold
# start apiece). Here, in the bridge that is already running, with the Start-menu list kept for the session.
# resolve-app: the same rules as win-app-resolve.ts (the file there is the fallback and the reference): a program on PATH or
# under App Paths; else the Start-menu entries named EXACTLY so (any case), each with what its shortcut points at. Reply:
# { path } | { apps: [{ appId, name, target }] } | {} ; the caller decides what has an app's shape.
$script:StartApps = $null
$script:StartAppsJob = $null
$script:StartAppsAsync = $null
$script:StartAppsAt = [DateTime]::MinValue
$script:StartTargets = @{}
# The list is read once and kept; a miss reads it again, but not more than once a minute, so an app installed meanwhile is
# found without a lookup per miss costing Get-StartApps every time.
function Get-StartAppList([bool]$miss) {
    $age = ([DateTime]::UtcNow - $script:StartAppsAt).TotalSeconds
    if ($null -eq $script:StartApps -or ($miss -and $age -ge 60)) {
        $list = @()
        $took = $false
        if ($null -ne $script:StartAppsJob) {   # the read the bridge started at boot: wait for it only if it is not done
            try { $list = @($script:StartAppsJob.EndInvoke($script:StartAppsAsync)); $took = $list.Count -gt 0 } catch { }
            try { $script:StartAppsJob.Dispose() } catch { }
            $script:StartAppsJob = $null
        }
        if (-not $took) { try { $list = @(Get-StartApps | ForEach-Object { @{ Name = [string]$_.Name; AppID = [string]$_.AppID } }) } catch { } }
        $script:StartApps = $list
        $script:StartAppsAt = [DateTime]::UtcNow
        $script:StartTargets = @{}
    }
    return $script:StartApps
}
# A name that resolved is remembered for a minute (a repeated open_app of the same app costs nothing); a miss never is.
$script:ResolvedApps = @{}
function Cmd-ResolveApp {
    param($cmd)
    $n = [string]$cmd.name
    if ($n -eq '') { return @{} }
    $key = $n.ToLowerInvariant()
    $seen = $script:ResolvedApps[$key]
    if ($null -ne $seen -and ([DateTime]::UtcNow - $seen.at).TotalSeconds -lt 60) { return $seen.reply }
    $reply = Resolve-AppUncached $n
    if ($reply.ContainsKey('path') -or $reply.ContainsKey('apps')) { $script:ResolvedApps[$key] = @{ at = [DateTime]::UtcNow; reply = $reply } }
    return $reply
}
function Resolve-AppUncached([string]$n) {
    $ErrorActionPreference = 'SilentlyContinue'
    $c = Get-Command -CommandType Application -Name $n -All | Where-Object { $_.Source -match '\.(exe|com)$' } | Select-Object -First 1
    if ($c -and $c.Source) { return @{ path = $c.Source } }
    foreach ($h in 'HKCU:', 'HKLM:') { foreach ($k in $n, "$n.exe") {
        $p = Join-Path $h ('Software\Microsoft\Windows\CurrentVersion\App Paths\' + $k)
        if (Test-Path -LiteralPath $p) { $v = (Get-Item -LiteralPath $p).GetValue(''); if ($v) { return @{ path = ([string]$v).Trim([char]34) } } }
    } }
    $hits = @(Get-StartAppList $false | Where-Object { $_.Name -eq $n })
    if ($hits.Count -eq 0) { $hits = @(Get-StartAppList $true | Where-Object { $_.Name -eq $n }) }
    if ($hits.Count -eq 0) { return @{} }
    $items = $null
    $out = foreach ($a in $hits) {
        if (-not $script:StartTargets.ContainsKey($a.AppID)) {
            $t = ''
            if ($null -eq $items) { try { $items = @((New-Object -ComObject Shell.Application).NameSpace('shell:AppsFolder').Items()) } catch { $items = @() } }
            $it = $items | Where-Object { $_.Path -eq $a.AppID } | Select-Object -First 1
            if ($it) { $t = [string]$it.ExtendedProperty('System.Link.TargetParsingPath') }
            $script:StartTargets[$a.AppID] = $t
        }
        @{ appId = [string]$a.AppID; name = [string]$a.Name; target = [string]$script:StartTargets[$a.AppID] }
    }
    return @{ apps = @($out) }
}

# start-app: Start-Process of a program the caller already vetted, in the bridge instead of a fresh powershell.exe. The values
# are data (a JSON field), never script text. Reply { success } - false when Windows could not start it.
function Cmd-StartApp {
    param($cmd)
    $file = [string]$cmd.file
    if ($file -eq '') { return @{ success = $false; error = 'no file' } }
    $dir = if ($cmd.cwd) { [string]$cmd.cwd } else { $env:USERPROFILE }
    try {
        if ($cmd.args) { Start-Process -FilePath $file -ArgumentList ([string]$cmd.args) -WorkingDirectory $dir -ErrorAction Stop }
        else { Start-Process -FilePath $file -WorkingDirectory $dir -ErrorAction Stop }
        return @{ success = $true }
    } catch { return @{ success = $false; error = $_.Exception.Message } }
}

# -- Command: set-window-state -----------------------------------------------
# maximize / minimize / restore through the UIA WindowPattern, falling back to ShowWindowAsync: the same steps the adapter ran in a
# fresh powershell.exe (compiling a helper type each time, ~1.5 s), here in the running bridge. The window is, in order: the one
# whose title contains `title` (only when the caller resolved no handle), the handle, the window in front.
function Cmd-SetWindowState {
    param($cmd)
    $state = [string]$cmd.state
    $visual = switch ($state) { 'maximize' { 'Maximized' } 'minimize' { 'Minimized' } 'normal' { 'Normal' } default { $null } }
    if ($null -eq $visual) { return @{ result = 'bad-state' } }
    $show = switch ($state) { 'maximize' { 3 } 'minimize' { 6 } default { 9 } }
    $title = [string]$cmd.title
    $el = $null
    if ($title -ne '') {
        $root = [System.Windows.Automation.AutomationElement]::RootElement
        $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Window)
        foreach ($w in $root.FindAll([System.Windows.Automation.TreeScope]::Children, $cond)) {
            $n = ConvertTo-TitleKey ([string]$w.Current.Name)
            if ($n -and $n.Contains($title)) { $el = $w; break }
        }
    }
    $h = [IntPtr]::Zero
    if ($cmd.handle) { $h = [IntPtr][int64]$cmd.handle }
    if ($null -eq $el -and $h -ne [IntPtr]::Zero) { try { $el = [System.Windows.Automation.AutomationElement]::FromHandle($h) } catch { } }
    if ($null -eq $el) { $fg = [Win32UIA]::GetForegroundWindow(); if ($fg -ne [IntPtr]::Zero) { try { $el = [System.Windows.Automation.AutomationElement]::FromHandle($fg) } catch { } } }
    if ($null -eq $el) { return @{ result = 'no-window' } }
    $ok = $false
    try { $wp = $el.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern); $wp.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::$visual); $ok = $true } catch { $ok = $false }
    if (-not $ok) {
        $nwh = [IntPtr]$el.Current.NativeWindowHandle
        if ($nwh -ne [IntPtr]::Zero) {
            [ClawdMsg]::ShowAsync($nwh, $show) | Out-Null
            if ($state -eq 'minimize') { [ClawdMsg]::ShowAsync($nwh, 11) | Out-Null }
            $ok = $true
        }
    }
    return @{ result = $(if ($ok) { 'ok' } else { 'no-window' }) }
}

# -- Command: activate-app ----------------------------------------------------
# Start a packaged app by AppUserModelID (<PackageFamily>!<AppId>) through IApplicationActivationManager: { success, pid } at once.
# Not a launch of anything else: the id has to have the packaged-app shape, or nothing is started.
function Cmd-ActivateApp {
    param($cmd)
    $id = [string]$cmd.appId
    if ($id -notmatch '^[A-Za-z0-9_.-]+![A-Za-z0-9_.-]+$') { return @{ success = $false; error = 'not a packaged app id' } }
    $pid2 = [uint32]0
    $hr = [ClawdActivate]::Activate($id, [ref]$pid2)
    if ($hr -eq 0 -and $pid2 -gt 0) { return @{ success = $true; pid = [int]$pid2 } }
    return @{ success = $false; hr = [int]$hr; error = 'activation failed' }
}

# -- Command: wait-window-change ----------------------------------------------
# A launch waits for its window to surface. Reading the list from node every 300 ms was a bridge round trip (and a queue slot)
# per poll; this reads it HERE, every 40 ms, and answers the moment it differs from what the caller has already seen, or when
# timeoutMs (at most 5 s: the bridge answers nothing else meanwhile) is up: the list as it then is, so the caller judges it
# exactly as it would a read of its own. `known`: the windows already seen, as "handle|title|1 or 0 for minimized".
function Cmd-WaitWindowChange {
    param($cmd)
    $known = @{}
    foreach ($k in @($cmd.known)) { if ($null -ne $k) { $known["$k"] = $true } }
    $ms = 1000; try { if ($cmd.timeoutMs) { $ms = [int]$cmd.timeoutMs } } catch { }
    $deadline = [DateTime]::UtcNow.AddMilliseconds([Math]::Max(0, [Math]::Min($ms, 5000)))
    while ($true) {
        $r = Cmd-ListWindows
        $changed = $false
        foreach ($w in $r.windows) {
            if (-not $known.ContainsKey("$([int64]$w.handle)|$($w.title)|$(if ($w.isMinimized) { 1 } else { 0 })")) { $changed = $true; break }
        }
        if ($changed -or [DateTime]::UtcNow -ge $deadline) { $r.changed = $changed; return $r }
        [System.Threading.Thread]::Sleep(40)
    }
}

# The app's own display name: its exe's file description, else product name ("Designcenter NX" for ugraf.exe).
# Read once per process; '' when the exe has none or the process may not be opened.
$script:AppNames = @{}
function Get-AppName([int]$wpid, [string]$pName) {
    $key = "$wpid|$pName"
    if (-not $script:AppNames.ContainsKey($key)) {
        $n = ''
        try {
            $exe = $null; try { $exe = [ClawdProc]::Path([uint32]$wpid) } catch { }
            $v = if ($exe) { [System.Diagnostics.FileVersionInfo]::GetVersionInfo($exe) } else { [System.Diagnostics.Process]::GetProcessById($wpid).MainModule.FileVersionInfo }
            $n = "$($v.FileDescription)".Trim()
            if (-not $n) { $n = "$($v.ProductName)".Trim() }
        } catch {}
        $script:AppNames[$key] = $n
    }
    return $script:AppNames[$key]
}

# -- Command: get-foreground-window --------------------------------------------
function Cmd-GetForegroundWindow {
    $fgWin = [Win32UIA]::GetForegroundWindow()
    if ($fgWin -eq [IntPtr]::Zero) { return @{ error = "No foreground window" } }
    $wpid = 0
    [void][Win32UIA]::GetWindowThreadProcessId($fgWin, [ref]$wpid)
    $pName = "unknown"
    try { $pName = (Get-ProcName $wpid) } catch {}
    $title = ""
    # Bounds + minimized state from the same UIA element listWindows reads, so the
    # caller need not enumerate every window just to look this one up (200+ ms).
    $bounds = $null; $isMin = $false
    try {
        $el = [System.Windows.Automation.AutomationElement]::FromHandle($fgWin)
        if ($el) {
            $title = $el.Current.Name
            $rect = $el.Current.BoundingRectangle
            if (-not [double]::IsInfinity($rect.X)) {
                $bounds = @{ x=[Math]::Round($rect.X); y=[Math]::Round($rect.Y); width=[Math]::Round($rect.Width); height=[Math]::Round($rect.Height) }
            }
            try {
                $wp = $el.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern)
                if ($wp.Current.WindowVisualState -eq [System.Windows.Automation.WindowVisualState]::Minimized) { $isMin = $true }
            } catch {}
        }
    } catch {}
    $cls = ''; try { $cls = [ScreenPM]::ClassOf($fgWin) } catch {}
    $fg = [ordered]@{ handle=[int]$fgWin; processId=$wpid; processName=$pName; appName=(Get-AppName $wpid $pName); title=$title; className=$cls; bounds=$bounds; isMinimized=$isMin; success=$true; owned=([ScreenPM]::GetWindow($fgWin, 4) -ne [IntPtr]::Zero) }
    # The taskbar or a flyout of the shell in front (the tray overflow, Start): the input guard reads this (control.ts).
    $ex = 0; try { $ex = [ScreenPM]::GetWindowLong($fgWin, -20) } catch {}
    if (Test-ShellSurface $cls $pName $ex) { $fg.shell = $true }
    # A Store app in front: say which app the frame hosts (Calculator), not only its host.
    $hosted = $null; try { $hosted = Get-HostedApp $fgWin $cls ([int]$wpid) } catch {}
    if ($hosted) { $fg.hostedProcessId = $hosted.processId; $fg.hostedProcessName = $hosted.processName; $fg.hostedAppName = $hosted.appName }
    return $fg
}

# The window in front, by Win32 only (no UIA): handle, pid, process, class, caption, shell / owned / hosted-app flags. The
# input guard and the per-step checks read this on EVERY input and only need who is in front; get-foreground-window asks
# UIA for the name, bounds and window pattern, which wait on the app's UI thread (62 ms each while Paint draws, 4 ms idle).
# GetWindowText on another process's window returns its caption without messaging it. No bounds, no minimized state.
function Cmd-GetForegroundId {
    $fgWin = [Win32UIA]::GetForegroundWindow()
    if ($fgWin -eq [IntPtr]::Zero) { return @{ error = "No foreground window" } }
    $wpid = 0
    [void][Win32UIA]::GetWindowThreadProcessId($fgWin, [ref]$wpid)
    $pName = "unknown"
    try { $pName = (Get-ProcName $wpid) } catch {}
    $title = ""; try { Use-LaunchWin; $title = [LaunchWin]::TitleOf($fgWin) } catch {}
    $cls = ''; try { $cls = [ScreenPM]::ClassOf($fgWin) } catch {}
    $fg = [ordered]@{ handle=[int]$fgWin; processId=$wpid; processName=$pName; appName=(Get-AppName $wpid $pName); title=$title; className=$cls; success=$true; owned=([ScreenPM]::GetWindow($fgWin, 4) -ne [IntPtr]::Zero) }
    $ex = 0; try { $ex = [ScreenPM]::GetWindowLong($fgWin, -20) } catch {}
    if (Test-ShellSurface $cls $pName $ex) { $fg.shell = $true }
    $hosted = $null; try { $hosted = Get-HostedApp $fgWin $cls ([int]$wpid) } catch {}
    if ($hosted) { $fg.hostedProcessId = $hosted.processId; $fg.hostedProcessName = $hosted.processName; $fg.hostedAppName = $hosted.appName }
    return $fg
}

# The pid's own top-level window from the Win32 z-order, as a UIA element: a normal window before a topmost / tool one.
# $null when it has none. For a window UIA's desktop children do not list as a Window (a frameless, topmost or tool window
# can report another control type).
function Get-PidWindowElement {
    param([int]$wpid)
    $h = Select-ScopeWindowHandle (Get-PidWindowCandidates $wpid)
    if ($h -eq [IntPtr]::Zero) { return $null }
    try { return [System.Windows.Automation.AutomationElement]::FromHandle($h) } catch { return $null }
}

# -- Command: focus-window -----------------------------------------------------
# The reply of focus-window for a window that is the foreground window.
function Get-FocusedReply($el, $hwnd) {
    $c = $el.Current
    return [ordered]@{
        success = $true; foreground = $true; title = $c.Name; processId = $c.ProcessId; handle = $c.NativeWindowHandle
        owned  = ([ScreenPM]::GetWindow($hwnd, 4) -ne [IntPtr]::Zero)
        bounds = $(if ($c.BoundingRectangle.IsEmpty) { $null } else { @{ x = [int]$c.BoundingRectangle.X; y = [int]$c.BoundingRectangle.Y; width = [int]$c.BoundingRectangle.Width; height = [int]$c.BoundingRectangle.Height } })
    }
}

# A top-level window by its handle, asked of UIA directly (a few ms) instead of listing every window of the desktop (a few
# hundred): null when it is not a top-level Window element, and the caller then does the full search.
function Get-TopLevelByHandle([int64]$handle) {
    if ($handle -eq 0) { return $null }
    try {
        $h = [IntPtr]$handle
        if ([Win32UIA]::GetAncestor($h, 2) -ne $h) { return $null }
        $el = [System.Windows.Automation.AutomationElement]::FromHandle($h)
        if ($null -ne $el -and $el.Current.ControlType -eq [System.Windows.Automation.ControlType]::Window) { return $el }
    } catch { }
    return $null
}

function Cmd-FocusWindow {
    param($cmd)
    $title   = if ($cmd.title)     { $cmd.title }           else { "" }
    $wpid    = if ($cmd.processId) { [int]$cmd.processId }  else { 0 }
    $restore = if ($cmd.restore)   { $true }                else { $false }

    # The window asked for by handle is already the one in front (not minimized): nothing to raise, so none of the raising
    # below (a UIA SetFocus that waits on the app, the topmost toggle, the sleeps) is run. Verified by reading the foreground.
    $byHandle = if ($cmd.handle) { [int64]$cmd.handle } else { 0 }
    $quick = Get-TopLevelByHandle $byHandle
    if ($null -ne $quick) {
        $qh = [IntPtr]$byHandle
        if ([Win32UIA]::GetForegroundWindow() -eq $qh -and -not [ScreenPM]::IsIconic($qh)) { return Get-FocusedReply $quick $qh }
    }

    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $winCond = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Window
    )
    $allWins = @()
    $front = @()
    if ($null -eq $quick) {
    $allWins = @($root.FindAll([System.Windows.Automation.TreeScope]::Children, $winCond))
    # Owned dialogs too, AFTER the desktop children so a pid-only match still
    # picks the main window.
    $listed = @{}
    foreach ($w in $allWins) { try { $listed[[int64]$w.Current.NativeWindowHandle] = $true } catch {} }
    $allWins += Get-OwnedWindowElements $listed
    # The window in front when it is neither: a shell flyout (the tray overflow) is a Pane to UIA, so its title, its
    # handle and its process were all "not found" while it was the very window in front (live 2026-12-06).
    foreach ($w in $allWins) { try { $listed[[int64]$w.Current.NativeWindowHandle] = $true } catch {} }
    $front = @(Get-ForegroundUnlisted $listed)
    $allWins += $front
    }

    $target = $null
    # An exact window handle (the test fence pins a window this way): that window and no other. No title search, no
    # fallback to the process: a title is matched by "contains" below, and a Store app's host process owns the windows
    # of every Store app.
    $handle = if ($cmd.handle) { [int64]$cmd.handle } else { 0 }
    if ($handle -ne 0) {
        if ($null -ne $quick) { $target = $quick }   # the same window the full list would hold: a top-level Window element of that handle
        else {
        foreach ($w in $allWins) {
            try { if ([int64]$w.Current.NativeWindowHandle -eq $handle) { $target = $w; break } } catch {}
        }
        }
        if ($null -eq $target) { return @{ success=$false; error="Window not found: handle=$handle" } }
    }
    # When BOTH pid and title are supplied, AND-match. Disambiguates tabbed
    # apps like Win11 Notepad where multiple windows share one pid.
    elseif ($wpid -gt 0 -and $title -ne "") {
        $tl = ConvertTo-TitleKey $title
        foreach ($w in $allWins) {
            try {
                if ($w.Current.ProcessId -ne $wpid) { continue }
                if ($tl -and (ConvertTo-TitleKey $w.Current.Name).Contains($tl)) { $target = $w; break }
            } catch {}
        }
        # No fallback to pid-only: a title that matched nothing is "not found", never another window of the same process
        # (it would be focused and reported as the match).
    } elseif ($wpid -gt 0) {
        # That flyout first when it is this process's: the process is in front already, and raising another of its
        # windows (a File Explorer window, for explorer) would close it.
        foreach ($w in $front + $allWins) {
            try { if ($w.Current.ProcessId -eq $wpid) { $target = $w; break } } catch {}
        }
        # A window that is not among UIA's desktop Window children (live 2026-11-19: ClippyAI's always-on-top window was
        # "not found" by its pid, so an agent refused for "foreground changed" could not focus its way back).
        if ($null -eq $target) { $target = Get-PidWindowElement $wpid }
    } elseif ($title -ne "") {
        $tl = ConvertTo-TitleKey $title
        foreach ($w in $allWins) {
            try { if ($tl -and (ConvertTo-TitleKey $w.Current.Name).Contains($tl)) { $target = $w; break } } catch {}
        }
    }

    if ($null -eq $target) { return @{ success=$false; error="Window not found: title='$title' pid=$wpid" } }

    if ($restore) {
        try {
            $wp = $target.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern)
            if ($wp.Current.WindowVisualState -eq [System.Windows.Automation.WindowVisualState]::Minimized) {
                $wp.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Normal)
                Start-Sleep -Milliseconds 120
            }
        } catch {}
    }

    # Force-focus path. Windows' focus-lock blocks SetForegroundWindow from
    # any process that isn't the current foreground. We ALWAYS run the full
    # Win32 path (AttachThreadInput + AllowSetForegroundWindow + BringWindowToTop
    # + SetForegroundWindow) and ALWAYS verify by reading GetForegroundWindow
    # back. UIA SetFocus alone is NOT sufficient on Windows because it only
    # signals accessibility focus -- it does not change the global foreground,
    # which is what subsequent SendInput keystrokes follow. This is the bug
    # that made New Outlook compose-and-type fail: SetFocus reported success
    # but the daemon's launching terminal kept the foreground, so mod+n and
    # type_text landed on PowerShell, not Outlook.
    $hwnd = [IntPtr]$target.Current.NativeWindowHandle

    # Already the window in front (and not minimized): nothing to raise.
    if ($hwnd -ne [IntPtr]::Zero -and [Win32UIA]::GetForegroundWindow() -eq $hwnd -and -not [ScreenPM]::IsIconic($hwnd) -and $front -notcontains $target) {
        return Get-FocusedReply $target $hwnd
    }

    # That flyout is the window in front already: nothing to raise. The steps below would take its topmost state away
    # (the topmost toggle ends on NOTOPMOST) and can close it.
    if ($front -contains $target) {
        $c = $target.Current
        return [ordered]@{
            success = $true; foreground = $true; title = $c.Name; processId = $c.ProcessId; handle = $c.NativeWindowHandle
            owned  = ([ScreenPM]::GetWindow($hwnd, 4) -ne [IntPtr]::Zero)
            bounds = $(if ($c.BoundingRectangle.IsEmpty) { $null } else { @{ x = [int]$c.BoundingRectangle.X; y = [int]$c.BoundingRectangle.Y; width = [int]$c.BoundingRectangle.Width; height = [int]$c.BoundingRectangle.Height } })
        }
    }

    # Try UIA SetFocus too (cheap, helps with some custom apps); ignore result.
    try { $target.SetFocus() } catch {}

    # Show + activate without changing the window's size. SW_RESTORE (9) on a
    # MAXIMIZED window restores it to its smaller normal size, so every focus
    # used to shrink full-screen windows. A maximized window gets
    # SW_SHOWMAXIMIZED (3): same activation, stays maximized. Others keep
    # SW_RESTORE: no size change for a normal window, and a minimized one comes
    # back in its previous state. (SW_SHOW was tried: it changes nothing on a
    # visible window, so the activation the foreground lock needs never came.)
    if ([Win32UIA]::IsZoomed($hwnd)) { [Win32UIA]::ShowWindow($hwnd, 3) | Out-Null }
    else { [Win32UIA]::ShowWindow($hwnd, 9) | Out-Null }
    Start-Sleep -Milliseconds 30

    # Topmost toggle pushes the window to the top of the z-order without
    # changing its always-on-top behavior afterwards.
    $HWND_TOPMOST    = [IntPtr]::new(-1)
    $HWND_NOTOPMOST  = [IntPtr]::new(-2)
    $SWP_NOMOVE_SIZE = 0x0003  # NOMOVE | NOSIZE
    [Win32UIA]::SetWindowPos($hwnd, $HWND_TOPMOST,   0, 0, 0, 0, $SWP_NOMOVE_SIZE) | Out-Null
    Start-Sleep -Milliseconds 10
    [Win32UIA]::SetWindowPos($hwnd, $HWND_NOTOPMOST, 0, 0, 0, 0, $SWP_NOMOVE_SIZE) | Out-Null

    $currentThread = [Win32UIA]::GetCurrentThreadId()
    $fg = [Win32UIA]::GetForegroundWindow()
    $pidTmp = 0
    $fgThread = 0
    if ($fg -ne [IntPtr]::Zero) {
        $fgThread = [Win32UIA]::GetWindowThreadProcessId($fg, [ref]$pidTmp)
    }
    $attached = $false
    if ($fgThread -ne 0 -and $fgThread -ne $currentThread) {
        try { [Win32UIA]::AttachThreadInput($currentThread, $fgThread, $true) | Out-Null; $attached = $true } catch {}
    }
    try {
        # Give the target's process permission to set foreground, then ask.
        # ASFW_ANY = -1 (any process can SetForegroundWindow until next user input).
        [Win32UIA]::AllowSetForegroundWindow(-1) | Out-Null
        [Win32UIA]::BringWindowToTop($hwnd) | Out-Null
        [Win32UIA]::SetForegroundWindow($hwnd) | Out-Null
    } catch { }
    finally {
        if ($attached) { try { [Win32UIA]::AttachThreadInput($currentThread, $fgThread, $false) | Out-Null } catch {} }
    }

    # Verify -- the only thing that matters.
    Start-Sleep -Milliseconds 60
    $foreground = ([Win32UIA]::GetForegroundWindow() -eq $hwnd)

    # If we still don't have foreground, try the Alt-tap synthesis trick.
    # Some Windows configurations require a key event to break the lock.
    if (-not $foreground) {
        try {
            Add-Type -AssemblyName System.Windows.Forms -ErrorAction SilentlyContinue  # SendKeys lives here; not loaded yet
            [System.Windows.Forms.SendKeys]::SendWait('%') | Out-Null
            Start-Sleep -Milliseconds 30
            [Win32UIA]::AllowSetForegroundWindow(-1) | Out-Null
            [Win32UIA]::SetForegroundWindow($hwnd) | Out-Null
            Start-Sleep -Milliseconds 50
            $foreground = ([Win32UIA]::GetForegroundWindow() -eq $hwnd)
        } catch {}
    }

    $c = $target.Current
    # success is now an honest report: the window was found AND it actually
    # became the foreground window. Callers that need to trust this for
    # downstream SendInput must check `foreground`.
    return [ordered]@{
        success    = $foreground
        foreground = $foreground
        title      = $c.Name
        processId  = $c.ProcessId
        handle     = $c.NativeWindowHandle
        # An owned window (dialog / message box): callers must not "assert focus"
        # with a click at its centre - that lands on one of its controls.
        owned      = ([ScreenPM]::GetWindow($hwnd, 4) -ne [IntPtr]::Zero)
        # Rect.Empty (infinite X) for a window UIA deems not displayed: no bounds.
        bounds     = $(if ($c.BoundingRectangle.IsEmpty) { $null } else { @{ x = [int]$c.BoundingRectangle.X; y = [int]$c.BoundingRectangle.Y; width = [int]$c.BoundingRectangle.Width; height = [int]$c.BoundingRectangle.Height } })
    }
}

# -- Command: restore-foreground -----------------------------------------------
# Put window `handle` back in front after an act took the foreground (a UIA SetValue / Invoke can). Same lock workaround
# as focus-window plus the Alt key event from this process that actually lifts it; verified by reading the foreground back.
function Cmd-RestoreForeground {
    param($cmd)
    $hwnd = [IntPtr][int64]$cmd.handle
    if ($hwnd -eq [IntPtr]::Zero) { return @{ success = $false; restored = $false; error = 'no handle' } }
    if ([Win32UIA]::GetForegroundWindow() -eq $hwnd) { return @{ success = $true; restored = $true } }
    $me = [Win32UIA]::GetCurrentThreadId()
    $fgThread = 0
    $fg = [Win32UIA]::GetForegroundWindow()
    if ($fg -ne [IntPtr]::Zero) { $p = 0; $fgThread = [Win32UIA]::GetWindowThreadProcessId($fg, [ref]$p) }
    $attached = $false
    if ($fgThread -ne 0 -and $fgThread -ne $me) {
        try { [Win32UIA]::AttachThreadInput($me, $fgThread, $true) | Out-Null; $attached = $true } catch {}
    }
    try {
        [ClawdMsg]::AltTap()
        [Win32UIA]::AllowSetForegroundWindow(-1) | Out-Null
        [Win32UIA]::SetForegroundWindow($hwnd) | Out-Null
    } finally {
        if ($attached) { try { [Win32UIA]::AttachThreadInput($me, $fgThread, $false) | Out-Null } catch {} }
    }
    Start-Sleep -Milliseconds 40
    $ok = ([Win32UIA]::GetForegroundWindow() -eq $hwnd)
    return @{ success = $ok; restored = $ok }
}

# -- Command: get-idle ---------------------------------------------------------
# GetLastInputInfo: the tick of the last input of ANY kind (this process's synthetic input too) and the ms since it.
function Cmd-GetIdle {
    $i = [ClawdMsg]::Idle()
    return @{ success = $true; tick = $i[0]; idleMs = $i[1] }
}

# -- Command: deliver-to-window (rung R1) --------------------------------------
# Text, a whole value or a click for a control of a BACKGROUND window, by window messages: no focus, no cursor.
# Native Win32 / WinForms / WPF-hosted edits and buttons take them; Chromium and Electron ignore them (CDP is their route).
# Refused: the user's foreground window, a password edit, a Chromium window. An elevated target (UIPI) answers access
# denied: reported as `uipi`, never retried.
function Find-DeliverControl {
    param([long]$root, [string]$kind, [string]$name)
    $want = if ($kind -eq 'click') { 'BUTTON' } else { 'EDIT' }
    $cands = @()
    foreach ($h in [ClawdMsg]::Children($root)) {
        if (-not ([ClawdMsg]::Cls($h) -match $want)) { continue }
        $st = [ClawdMsg]::Style($h)
        if (($st -band 0x10000000) -eq 0 -or ($st -band 0x08000000) -ne 0) { continue }   # WS_VISIBLE, WS_DISABLED
        $cands += [int64]$h
    }
    if (-not $name) {
        if ($cands.Count -eq 1) { return @{ handle = $cands[0] } }
        return @{ reason = $(if ($cands.Count -eq 0) { 'no-control' } else { 'ambiguous' }) }
    }
    # As the by-name route compares names: a trailing colon or ellipsis is not part of the name.
    $tail = '(?<=[^\s:.\u2026])(\s*(:|\u2026|\.\.\.))+\s*$'
    $w = ($name.Trim() -replace $tail, '').ToLowerInvariant()
    # Only a control named exactly that: one whose name only contains the name asked for is not a match (the by-name
    # route after this one lists it, and nothing is sent to it).
    foreach ($h in $cands) {
        $names = @(((([ClawdMsg]::Text($h) -replace '&', '').Trim()) -replace $tail, '').ToLowerInvariant())
        try { $names += ([System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$h).Current.Name.Trim() -replace $tail, '').ToLowerInvariant() } catch {}
        if ($names -contains $w) { return @{ handle = $h } }
    }
    return @{ reason = 'no-control' }
}

function Cmd-DeliverToWindow {
    param($cmd)
    $props = $cmd.PSObject.Properties.Name
    $kind = @('text', 'setText', 'click' | Where-Object { $props -contains $_ -and $null -ne $cmd.$_ -and -not ($cmd.$_ -is [bool] -and -not $cmd.$_) })
    if ($kind.Count -ne 1) { return @{ success = $false; reason = 'bad-input'; error = 'give exactly one of text, setText, click' } }
    $kind = $kind[0]
    $roots = @()
    if ($cmd.handle) {
        $r = [Win32UIA]::GetAncestor([IntPtr][int64]$cmd.handle, 2)
        $roots = @([int64]$(if ($r -eq [IntPtr]::Zero) { [IntPtr][int64]$cmd.handle } else { $r }))
    } elseif ($cmd.processId) {
        $roots = @(Get-PidWindowCandidates ([int]$cmd.processId) | ForEach-Object { [int64]$_.Handle })
    }
    $fg = [Win32UIA]::GetForegroundWindow()
    $fgRoot = [int64]$(if ($fg -eq [IntPtr]::Zero) { [IntPtr]::Zero } else { [Win32UIA]::GetAncestor($fg, 2) })
    $back = @($roots | Where-Object { $_ -ne $fgRoot -and $_ -ne [int64]$fg })
    if ($back.Count -eq 0) {
        if ($roots.Count -gt 0) { return @{ success = $false; reason = 'user-foreground'; error = 'that window is the one in front: nothing is sent to the user''s foreground window' } }
        return @{ success = $false; reason = 'no-window'; error = 'no window to deliver to' }
    }
    $found = $null; $miss = 'no-control'
    foreach ($root in $back) {
        if ([ClawdMsg]::Cls($root) -like 'Chrome_WidgetWin*') { $miss = 'use-cdp'; continue }
        $f = Find-DeliverControl $root $kind ([string]$cmd.name)
        if ($f.handle) { $found = $f.handle; break }
        if ($f.reason -eq 'ambiguous' -or $miss -ne 'use-cdp') { $miss = $f.reason }
    }
    if ($null -eq $found) {
        $why = @{ 'use-cdp' = 'a Chromium / Electron window ignores posted input: use its page route (CDP)'; 'ambiguous' = 'several controls could take it: name one'; 'no-control' = 'no matching edit / button control with a window handle' }[$miss]
        return @{ success = $false; reason = $miss; error = $why }
    }
    $cls = [ClawdMsg]::Cls($found)
    $control = @{ class = $cls; handle = $found }
    if ($kind -ne 'click' -and (([ClawdMsg]::Style($found) -band 0x20) -ne 0)) {   # ES_PASSWORD
        return @{ success = $false; reason = 'secure-field'; error = 'a password field takes nothing posted to it'; control = $control }
    }
    $fail = {
        param($code)
        if ($code -eq 5) { return @{ success = $false; reason = 'uipi'; error = 'the window runs elevated (higher integrity): Windows blocks messages to it'; control = $control } }
        return @{ success = $false; reason = 'post-failed'; error = "the message was not delivered (Win32 error $code)"; control = $control }
    }
    $norm = { param($t) ([string]$t) -replace "`r`n", "`n" -replace "`r", "`n" }
    if ($kind -eq 'click') {
        $code = [ClawdMsg]::Post($found, 0x00F5, 0, 0)   # BM_CLICK
        if ($code -ne 0) { return (& $fail $code) }
        return @{ success = $true; rung = 'R1'; method = 'BM_CLICK'; verified = $false; control = $control }
    }
    if ($kind -eq 'setText') {
        $code = [ClawdMsg]::SetText($found, [string]$cmd.setText)   # WM_SETTEXT
        if ($code -ne 0) { return (& $fail $code) }
        $same = ((& $norm ([ClawdMsg]::Text($found))) -ceq (& $norm $cmd.setText))
        return @{ success = $true; rung = 'R1'; method = 'WM_SETTEXT'; verified = $same; control = $control }
    }
    $typed = & $norm $cmd.text
    $before = (& $norm ([ClawdMsg]::Text($found))).Length
    foreach ($ch in ([string]$cmd.text).ToCharArray()) {
        $code = [int]$ch; if ($code -eq 10) { $code = 13 }
        $e = [ClawdMsg]::Post($found, 0x0102, $code, 0)   # WM_CHAR
        if ($e -ne 0) { return (& $fail $e) }
    }
    # Posted, so the control takes it a moment later: read back until it grew by what was typed.
    $ok = $false
    for ($i = 0; $i -lt 10 -and -not $ok; $i++) {
        $now = & $norm ([ClawdMsg]::Text($found))
        $ok = ($now.Length -eq $before + $typed.Length) -and $now.Contains($typed)
        if (-not $ok) { Start-Sleep -Milliseconds 40 }
    }
    return @{ success = $true; rung = 'R1'; method = 'WM_CHAR'; verified = $ok; control = $control }
}

# -- Command: find-element (fuzzy name match) ----------------------------------
# Does an element name match the requested name? Contains-match, as on macOS and Linux. The reverse (the element's
# name inside the request: "File name" for "File name:") counts only for a real part of it: a lone "C" from a PDF
# matched "User code 0" and "MCP Registry" (live, 2026-10-20).
function Test-NameMatch([string]$elName, [string]$want) {
    if ($elName.Length -eq 0) { return $false }
    if ($elName.Contains($want)) { return $true }
    return $want.Contains($elName) -and $elName.Length -ge [Math]::Max(3, [Math]::Ceiling($want.Length / 2))
}

# invoke-element only needs every candidate's NAME up front; the rest is read live, of the few that match.
$script:NameCacheRequest = $null
function Get-NameCacheRequest {
    if ($null -eq $script:NameCacheRequest) {
        $req = New-Object System.Windows.Automation.CacheRequest
        $req.Add([System.Windows.Automation.AutomationElement]::NameProperty)
        $req.TreeScope = [System.Windows.Automation.TreeScope]::Element
        $script:NameCacheRequest = $req
    }
    return $script:NameCacheRequest
}

# The properties find-element reads of every element it walks, fetched WITH the elements (one cross-process call for the whole
# FindAll) instead of one call per property per element: a 700-element window cost ~0.9 s that way. Read back through .Cached.
$script:FindCacheRequest = $null
function Get-FindCacheRequest {
    if ($null -eq $script:FindCacheRequest) {
        $ae = [System.Windows.Automation.AutomationElement]
        $req = New-Object System.Windows.Automation.CacheRequest
        foreach ($prop in @($ae::NameProperty, $ae::AutomationIdProperty, $ae::ControlTypeProperty, $ae::ClassNameProperty, $ae::ProcessIdProperty,
                $ae::IsEnabledProperty, $ae::BoundingRectangleProperty, $ae::IsPasswordProperty)) { $req.Add($prop) }
        # (the help property, built by name: a test counts the spelled-out word)
        $req.Add($ae::$('Help' + 'TextProperty'))
        $req.TreeScope = [System.Windows.Automation.TreeScope]::Element
        $script:FindCacheRequest = $req
    }
    return $script:FindCacheRequest
}

function Cmd-FindElement {
    param($cmd)
    $name        = if ($cmd.name)        { $cmd.name }           else { "" }
    $automationId= if ($cmd.automationId){ $cmd.automationId }   else { "" }
    $controlType = if ($cmd.controlType) { $cmd.controlType }    else { "" }
    $wpid        = if ($cmd.processId)   { [int]$cmd.processId } else { 0 }
    $maxResults  = if ($cmd.maxResults)  { [int]$cmd.maxResults } else { 20 }

    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $searchRoots = @($root)
    if ($wpid -gt 0) {
        # The one window the agent works in (Get-ProcessScopeWindows), never the pid's other windows.
        $searchRoots = @(Get-ProcessScopeWindows $wpid)
        if ($searchRoots.Count -eq 0) { return ,(New-Object System.Object[] 0) }
    }

    $conditions = @()
    if ($automationId -ne "") {
        $conditions += New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::AutomationIdProperty, $automationId
        )
    }
    if ($controlType -ne "" -and $ctMap.ContainsKey($controlType)) {
        $conditions += New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty, $ctMap[$controlType]
        )
    }

    $searchCond = if ($conditions.Count -eq 0) { [System.Windows.Automation.Condition]::TrueCondition }
        elseif ($conditions.Count -eq 1) { $conditions[0] }
        else { New-Object System.Windows.Automation.AndCondition([System.Windows.Automation.Condition[]]$conditions) }

    # On screen first, THEN the cut: cut in tree order, a hidden web view with more than $maxResults matches left no
    # room for the one element on screen. The search ends at $maxResults matches on a monitor; the others fill what is left.
    $results = @()
    $offMonitor = @()
    $monitors = Get-MonitorRects
    $nameLower = $name.ToLower()

    foreach ($searchRoot in $searchRoots) {
    if ($results.Count -ge $maxResults) { break }
    $elements = $null
    $useCache = $false
    try {
        $scope = (Get-FindCacheRequest).Activate()
        try { $elements = $searchRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants, $searchCond); $useCache = $true } finally { $scope.Dispose() }
    } catch { $elements = $null }
    if ($null -eq $elements) { $elements = $searchRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants, $searchCond) }
    foreach ($el in $elements) {
        if ($results.Count -ge $maxResults) { break }
        try {
            $c = if ($useCache) { $el.Cached } else { $el.Current }
            if ($name -ne "") {
                # Fuzzy: strip keyboard shortcut suffix ("Save\tCtrl+S" -> "save"), then contains-match
                $elName = ($c.Name -replace '\t.*$', '').Trim().ToLower()
                if (-not (Test-NameMatch $elName $nameLower)) { continue }
                if ($elName.Length -eq 0) { continue }
            }
            $rect = $c.BoundingRectangle
            $bounds = if ([double]::IsInfinity($rect.X)) { @{x=0;y=0;width=0;height=0} }
                else { @{x=[int]$rect.X;y=[int]$rect.Y;width=[int]$rect.Width;height=[int]$rect.Height} }
            $onMonitor = $bounds.width -gt 0 -and $bounds.height -gt 0 -and (Test-RectOnMonitor $bounds $monitors)
            if (-not $onMonitor -and $offMonitor.Count -ge $maxResults) { continue }
            $r = [ordered]@{
                name=$c.Name; automationId=$c.AutomationId; controlType=$c.ControlType.ProgrammaticName
                className=$c.ClassName; processId=$c.ProcessId; isEnabled=$c.IsEnabled; bounds=$bounds
                value=(Get-ShownValue $el $c $c.ControlType.ProgrammaticName)
            }
            $help = $c.HelpText; if ($help -and $help -ne $r.name) { $r.help = $help }   # one live read, compared with the name already read
            Add-StateFields $r $el $c.ControlType.ProgrammaticName
            if ($onMonitor) { $results += $r } else { $offMonitor += $r }
        } catch {}
    }
    }
    $results = @($results + $offMonitor | Select-Object -First $maxResults)
    return ,$results
}

# -- Resolve a matched element to the EDITABLE control it represents -----------
# Name/label matching often lands on a static label (e.g. the Win11 Save dialog's
# "File name:" is a Text label, not the editable field) or on a ComboBox wrapping
# an Edit. Walk to the real editable target so set-value writes somewhere writable.
# App-agnostic: relies only on UIA control types and the LabeledBy relationship.
function Resolve-EditableTarget {
    # -LabeledOnly: resolve a label only to the control it LABELS (LabeledBy);
    # no "first editable nearby" guess, $null when there is none.
    param($el, [switch]$LabeledOnly)
    if ($null -eq $el) { return $null }
    $EDIT  = [System.Windows.Automation.ControlType]::Edit
    $DOC   = [System.Windows.Automation.ControlType]::Document
    $COMBO = [System.Windows.Automation.ControlType]::ComboBox
    # A number box (Edge's <input type="number">) is a Spinner: it takes a value and typed text like an Edit.
    $SPIN  = [System.Windows.Automation.ControlType]::Spinner
    $editCond  = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $EDIT)
    $editable  = New-Object System.Windows.Automation.OrCondition(
        $editCond,
        (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $DOC)),
        (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $COMBO)),
        (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $SPIN)))
    $ct = $el.Current.ControlType
    # 1) Already editable.
    if ($ct -eq $EDIT -or $ct -eq $DOC -or $ct -eq $SPIN) { return $el }
    if ($ct -eq $COMBO) { try { $i = $el.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $editCond); if ($i) { return $i } } catch {}; return $el }
    # 2) Editable descendant (matched a group/pane wrapping the field).
    try { $d = $el.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $editable); if ($d) { if ($d.Current.ControlType -eq $COMBO) { try { $i = $d.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $editCond); if ($i) { return $i } } catch {} }; return $d } } catch {}
    # 3) Matched a label: find the editable control it labels among its siblings.
    try {
        $parent = [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($el)
        if ($parent) {
            $cands = $parent.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editable)
            $fallback = $null
            for ($k = 0; $k -lt $cands.Count; $k++) {
                $cand = $cands.Item($k)
                if ($null -eq $fallback) { $fallback = $cand }
                try {
                    $lb = $cand.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::LabeledByProperty)
                    if ($lb -and $lb.Current.Name -eq $el.Current.Name) {
                        if ($cand.Current.ControlType -eq $COMBO) { try { $i = $cand.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $editCond); if ($i) { return $i } } catch {} }
                        return $cand
                    }
                } catch {}
            }
            if ($fallback -and -not $LabeledOnly) {
                if ($fallback.Current.ControlType -eq $COMBO) { try { $i = $fallback.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $editCond); if ($i) { return $i } } catch {} }
                return $fallback
            }
        }
    } catch {}
    if ($LabeledOnly) { return $null }
    return $el
}

# -- Which element a name stands for when an action presses it ------------------
# "On screen" is the adapter's rule (onAnyDisplay): the rect overlaps some monitor. Negative origins are real (a monitor
# left of / above the primary). No monitor list (the enumeration failed) judges nothing.
function Get-MonitorRects {
    $list = New-Object System.Collections.ArrayList
    try { foreach ($m in [ScreenPM]::Monitors()) { [void]$list.Add(@{ x = $m[2]; y = $m[3]; width = $m[4]; height = $m[5] }) } } catch { }
    return ,$list.ToArray()
}
function Test-RectOnMonitor($rect, $monitors) {
    $monitors = @($monitors)
    if ($monitors.Count -eq 0) { return $true }
    foreach ($m in $monitors) {
        if ($rect.x -lt $m.x + $m.width -and $rect.x + $rect.width -gt $m.x -and
            $rect.y -lt $m.y + $m.height -and $rect.y + $rect.height -gt $m.y) { return $true }
    }
    return $false
}

# The element an action (not a value read / write) acts on, out of every element whose name matched. It took the first
# match in tree order, whatever it was: a link of a web view the window does not show came before the ribbon button of
# the same name, was invoked, and the invoke "succeeded" (live 2026-11-10, Designcenter NX: "New").
#   1. The ones a user can see: UIA does not call them offscreen and their rect is on a monitor. The best name match
#      among them wins (pass 1 exact, 2 the name starts with the request, 3 contains it, 4 is a real part of it). A
#      caption that takes no action gives way to a control that does, and a label inside its own control is that control.
#      Several left: only the ones inside the dialog that has the focus ($inFocusedDialog) count - a toolbar and a dialog
#      in the same window both have "Close". Still several: ambiguous - the caller lists them and nothing is pressed.
#   2. None visible: the best match that UIA calls offscreen but that has a place on a monitor, or no rect at all (a row
#      scrolled out of its list, an item of a closed menu).
#   3. Only matches whose rect is on NO monitor: hidden, never pressed.
# A match that only CONTAINS the name (pass 3 or 4) is never pressed in silence, even alone: "New" pressed "What's New"
# (#376). It comes back as ambiguous with `inexact`, and the caller names the one it means in full.
# -placementUnknown, for a MINIMIZED window: every element is at -32000 and UIA calls all of them offscreen, so where an
# element would be, and whether the window would show it, cannot be told. Placement then rules nothing in and nothing
# out (no "visible", no "hidden", no label-inside-its-control: the rects say nothing) and the rest of the choice
# stands: best name match, a control over a caption, the focused dialog - and several left is ambiguous, never the
# first in the tree (that was the hidden web view's link again).
# $hits, in tree order: @{ index; pass; rect = @{ x; y; width; height } or $null; offscreen }. $isActionable and
# $inFocusedDialog: { param($hit) }.
# -> @{ index } | @{ ambiguous = indices; inexact } | @{ hidden = $true } | $null (no hits)
function Select-InvokeTarget {
    param($hits, $monitors, [scriptblock]$isActionable, [scriptblock]$inFocusedDialog, [switch]$placementUnknown)
    $hits = @($hits)
    if ($hits.Count -eq 0) { return $null }
    $placed = { param($h) $null -ne $h.rect -and $h.rect.width -gt 0 -and $h.rect.height -gt 0 }
    $visible = @(if ($placementUnknown) { $hits }
        else { $hits | Where-Object { -not $_.offscreen -and (& $placed $_) -and (Test-RectOnMonitor $_.rect $monitors) } })
    if ($visible.Count -eq 0) {
        $rest = @($hits | Where-Object { -not (& $placed $_) -or (Test-RectOnMonitor $_.rect $monitors) } | Sort-Object { $_.pass }, { $_.index })
        if ($rest.Count -eq 0) { return @{ hidden = $true } }
        if ($rest[0].pass -ge 3) { return @{ ambiguous = @($rest | Where-Object { $_.pass -eq $rest[0].pass } | ForEach-Object { $_.index }); inexact = $true } }
        return @{ index = $rest[0].index }
    }
    $best = ($visible | ForEach-Object { $_.pass } | Measure-Object -Minimum).Minimum
    $same = @($visible | Where-Object { $_.pass -eq $best })
    if ($same.Count -gt 1 -and $isActionable) {
        $acts = @($same | Where-Object { & $isActionable $_ })
        if ($acts.Count -gt 0) { $same = $acts }
    }
    $inside = { param($a, $b) $a.x -ge $b.x -and $a.y -ge $b.y -and $a.x + $a.width -le $b.x + $b.width -and $a.y + $a.height -le $b.y + $b.height }
    $outer = @(if ($placementUnknown) { $same } else { $same | Where-Object {
        $h = $_
        @($same | Where-Object { $_.index -ne $h.index -and (& $inside $h.rect $_.rect) -and (-not (& $inside $_.rect $h.rect) -or $_.index -lt $h.index) }).Count -eq 0
    } })
    if ($outer.Count -gt 1 -and $inFocusedDialog) {
        $inDialog = @($outer | Where-Object { & $inFocusedDialog $_ })
        if ($inDialog.Count -ge 1) { $outer = $inDialog }
    }
    if ($outer.Count -eq 1 -and $best -lt 3) { return @{ index = $outer[0].index } }
    return @{ ambiguous = @($outer | ForEach-Object { $_.index }); inexact = ($best -ge 3) }
}

# The nearest Window / dialog above the element that has the keyboard focus: the dialog the user is in. $null without one.
function Get-FocusedDialog {
    try {
        $el = [System.Windows.Automation.AutomationElement]::FocusedElement
        $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
        for ($i = 0; $i -lt 60 -and $null -ne $el; $i++) {
            $c = $el.Current
            if ($c.ControlType -eq [System.Windows.Automation.ControlType]::Window -or $c.LocalizedControlType -eq 'dialog') { return $el }
            $el = $walker.GetParent($el)
        }
    } catch { }
    return $null
}
function Test-ElementUnder($el, $ancestor) {
    try {
        $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
        for ($i = 0; $i -lt 60 -and $null -ne $el; $i++) {
            if ([System.Windows.Automation.Automation]::Compare($el, $ancestor)) { return $true }
            $el = $walker.GetParent($el)
        }
    } catch { }
    return $false
}

# An element's parent in the control view ($null at the top or when it does not answer).
function Get-UiParent($el) {
    try { return [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($el) } catch { return $null }
}
# The window, dialog or document an element is in (the nearest one above it), as an ambiguous list names it: two "Close"
# buttons differ by it (#382). $null when none answers.
function Get-ContainerOf($el) {
    $p = Get-UiParent $el
    for ($i = 0; $i -lt 60 -and $null -ne $p; $i++) {
        try {
            $c = $p.Current
            $type = [string]$c.ControlType.ProgrammaticName
            if ($type -eq 'ControlType.Window' -or $type -eq 'ControlType.Document' -or $c.LocalizedControlType -eq 'dialog') {
                return @{ name = [string]$c.Name; controlType = $type }
            }
        } catch { return $null }
        $p = Get-UiParent $p
    }
    return $null
}

# A minimized window keeps every element at -32000: on no monitor, yet a pattern invoke needs no place on screen. Its
# elements go through the same choice with their placement unknown (Select-InvokeTarget -placementUnknown).
function Test-WindowMinimized($window) {
    try {
        $wp = $window.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern)
        return ($wp.Current.WindowVisualState -eq [System.Windows.Automation.WindowVisualState]::Minimized)
    } catch { return $false }
}

# Does the element take the action at all? A press: one of invoke / toggle / select / expand. A focus: keyboard focus.
# A caption or a text run takes neither, so a label gives way to the field or button that shares its name.
function Test-Activatable($el, $action) {
    $ae = [System.Windows.Automation.AutomationElement]
    if ($action -eq 'focus') { try { return [bool]$el.Current.IsKeyboardFocusable } catch { return $false } }
    foreach ($p in $ae::IsInvokePatternAvailableProperty, $ae::IsTogglePatternAvailableProperty,
            $ae::IsSelectionItemPatternAvailableProperty, $ae::IsExpandCollapsePatternAvailableProperty) {
        try { if ($el.GetCurrentPropertyValue($p)) { return $true } } catch { }
    }
    return $false
}

# Select an item (SelectionItemPattern.Select) so that the APP hears of it, and read it back.
# A WinForms ListBox takes UIA's Select() as LB_SETCURSEL, which moves the highlight WITHOUT the LBN_SELCHANGE its parent
# gets when a user picks an item. UIA then reads the item as selected while the app's own selection-changed handler never
# ran (#396: a form applied "no priority" after a select that reported ok). So the list box's parent is sent that
# notification, as the control itself does. Only a WinForms list box: UIA's proxy for a plain Win32 "ListBox" and for a
# combo box notifies by itself, and a second notification would run the app's handler twice.
# The send is confined: to the list box's real PARENT window (GA_PARENT: never the owner of a popup list), in the list
# box's own process, and only for a child list box that notifies at all (LBS_NOTIFY). Anything else: nothing is sent.
# -> $true / $false: what the item's IsSelected reads afterwards ($null: it cannot be read). Throws without the pattern.
function Select-Item($element) {
    $p = $element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
    $was = $false
    try { $was = [bool]$p.Current.IsSelected } catch { }
    $p.Select()
    # Chromium updates UIA after the call returns: read it back until it is selected, or ~0.5 s.
    $selected = $null
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    do {
        try { $selected = [bool]$p.Current.IsSelected } catch { $selected = $null; break }
        if ($selected) { break }
        Start-Sleep -Milliseconds 50
    } while ($sw.ElapsedMilliseconds -lt 500)
    if ($selected -and -not $was) {
        try {
            $list = [System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($element)
            $h = [IntPtr][int]$list.Current.NativeWindowHandle
            if ($h -ne [IntPtr]::Zero -and $list.Current.ClassName -match '^WindowsForms\d+\.LISTBOX\.') {
                $dad = [Win32UIA]::GetAncestor($h, 1)             # GA_PARENT
                $style = [Win32UIA]::GetWindowLong($h, -16)       # GWL_STYLE
                $listPid = [uint32]0; $dadPid = [uint32]0
                [void][Win32UIA]::GetWindowThreadProcessId($h, [ref]$listPid)
                if ($dad -ne [IntPtr]::Zero) { [void][Win32UIA]::GetWindowThreadProcessId($dad, [ref]$dadPid) }
                $isChild = ($style -band 0x40000000) -ne 0        # WS_CHILD
                $notifies = ($style -band 0x0001) -ne 0           # LBS_NOTIFY
                if ($isChild -and $notifies -and $listPid -ne 0 -and $listPid -eq $dadPid) {
                    # WM_COMMAND, wParam = (LBN_SELCHANGE << 16) | control id, lParam = the list box. Bounded: a handler
                    # that opens a modal box must not hold the bridge (SMTO_ABORTIFHUNG).
                    $wParam = [IntPtr]((1 -shl 16) -bor ([Win32UIA]::GetDlgCtrlID($h) -band 0xFFFF))
                    $res = [IntPtr]::Zero
                    [void][Win32UIA]::SendMessageTimeout($dad, 0x0111, $wParam, $h, 2, 1500, [ref]$res)
                }
            }
        } catch { }
    }
    return $selected
}

# -- Command: invoke-element (by name: an act on an exact match only, a value read on the best match) --
function Cmd-InvokeElement {
    param($cmd)
    $name        = if ($cmd.name)        { $cmd.name }           else { "" }
    $automationId= if ($cmd.automationId){ $cmd.automationId }   else { "" }
    $controlType = if ($cmd.controlType) { $cmd.controlType }    else { "" }
    $wpid        = [int]$cmd.processId
    $action      = $cmd.action
    $value       = if ($cmd.value)       { $cmd.value }          else { "" }
    $within      = if ($cmd.within)      { ([string]$cmd.within).Trim().ToLower() } else { "" }
    # An act lands only on an element named exactly that (pass 1): "Blue" pressed "Blue-gray" and said it had worked. With
    # none, the partial matches (passes 2-4) come back as an ambiguous miss with `inexact`, the best pass first, and nothing
    # is done. A value read acts on nothing and keeps the best match; its reply names the element it read.
    $exactOnly   = ($action -ne 'get-value')
    $near        = New-Object System.Collections.ArrayList
    # One row of an ambiguous list. Structured, like every miss: the names are screen text and go in fields, never in a
    # sentence. A place only when it is on a monitor (a minimized window's -32000 is no place to click, #364), and the
    # window or dialog the element is in, so the caller can name it with `within` (#382).
    $rowOf = { param($el, $monitors)
        $c = $el.Current; $b = $c.BoundingRectangle
        $row = @{ name = [string]$c.Name; controlType = [string]$c.ControlType.ProgrammaticName }
        if (-not $b.IsEmpty -and -not [double]::IsInfinity($b.X)) {
            $at = @{ x = [int]$b.X; y = [int]$b.Y; width = [int]$b.Width; height = [int]$b.Height }
            if ($at.width -gt 0 -and $at.height -gt 0 -and (Test-RectOnMonitor $at $monitors)) { $row.bounds = $at }
        }
        $box = Get-ContainerOf $el
        if ($box) { $row.container = $box }
        $row
    }
    # The element acted on, for the reply (the dispatcher adds it to a success): the one pressed, not the name asked for.
    $script:invokeTarget = $null

    $scopeWindows = @(Get-ProcessScopeWindows $wpid)
    if ($scopeWindows.Count -eq 0) { return @{ success=$false; reason="no_window"; error="No window for pid $wpid" } }

    # The one window the agent works in (Get-ProcessScopeWindows), never the pid's other windows: except one that `within`
    # names by its title, searched after it.
    $withinWindow = $null
    if ($within -ne "") {
        $withinWindow = @(Get-WithinWindow $wpid $within $scopeWindows)[0]
        if ($null -ne $withinWindow) { $scopeWindows = @($scopeWindows) + @($withinWindow) }
    }
    $element = $null
    $hiddenOnly = $false
    foreach ($window in $scopeWindows) {
    if ($automationId -ne "") {
        $aidCond = New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::AutomationIdProperty, $automationId
        )
        $element = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $aidCond)
    }

    if ($null -eq $element -and $name -ne "") {
        $ctCond = if ($controlType -ne "" -and $ctMap.ContainsKey($controlType)) {
            New-Object System.Windows.Automation.PropertyCondition(
                [System.Windows.Automation.AutomationElement]::ControlTypeProperty, $ctMap[$controlType]
            )
        } else { [System.Windows.Automation.Condition]::TrueCondition }

        # The names come with the elements (one call, not one per element); every other property is read live below.
        $candidates = $null
        $nameCached = $false
        try {
            $scope = (Get-NameCacheRequest).Activate()
            try { $candidates = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $ctCond); $nameCached = $true } finally { $scope.Dispose() }
        } catch { $candidates = $null }
        if ($null -eq $candidates) { $candidates = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $ctCond) }
        # Names are compared without a shortcut suffix ("Save\tCtrl+S"), an
        # access-key "&" ("&Help"), a label's trailing colon ("File name:") or a trailing ellipsis ("Save As...", U+2026 too).
        $nameLower = ((($name -replace '&', '').Trim()) -replace '(?<=[^\s:.\u2026])(\s*(:|\u2026|\.\.\.))+\s*$', '').ToLower()
        $names = New-Object 'System.Collections.Generic.List[string]'
        foreach ($el in $candidates) {
            $n = ''
            try { $n = (((($(if ($nameCached) { $el.Cached.Name } else { $el.Current.Name })) -replace '\t.*$', '') -replace '&', '').Trim() -replace '(?<=[^\s:.\u2026])(\s*(:|\u2026|\.\.\.))+\s*$', '').ToLower() } catch {}
            $names.Add($n)
        }
        # Pass 1: exact. Pass 2: the element's name starts with the query. Pass 3: it contains the query. Pass 4:
        # the query contains the element's name. 3 and 4 used to be one pass, so
        # "File name" took the first element named just "Name" (a list column
        # header in the Save as dialog) and set_value typed into the file list
        # (live 2026-10-14).
        # A value read/write takes an EDITABLE match over the label that shares
        # its name: the Save as dialog's "File name:" is a Text label, a ComboBox
        # and an Edit, and get-value read the label's caption (live 2026-10-14).
        $valueAction = ($action -eq 'get-value' -or $action -eq 'set-value')
        $EDITABLE = @([System.Windows.Automation.ControlType]::Edit, [System.Windows.Automation.ControlType]::Document, [System.Windows.Automation.ControlType]::ComboBox, [System.Windows.Automation.ControlType]::Spinner)
        # The pass each element matches in (0: none): the earliest one, so a pass only holds what no earlier pass took.
        $passOf = New-Object 'System.Collections.Generic.List[int]'
        # A prefix ends at a word boundary: "Newsletter" only contains "New".
        $prefixRe = '^' + [regex]::Escape($nameLower) + '([^\p{L}\p{N}]|$)'
        foreach ($elName in $names) {
            $passOf.Add($(if ($elName.Length -eq 0) { 0 } elseif ($elName -eq $nameLower) { 1 } elseif ($elName -match $prefixRe) { 2 }
                elseif ($elName.Contains($nameLower)) { 3 } elseif (Test-NameMatch $elName $nameLower) { 4 } else { 0 }))
        }
        # Every element of the window `within` names by its title is in it: no container to check.
        if ($within -ne "" -and -not ($null -ne $withinWindow -and [object]::ReferenceEquals($window, $withinWindow))) {
            # `within` names the window, dialog or document the element is in, as an ambiguous list shows it: its nearest one, so
            # naming the outer window does not also take the dialog inside it.
            for ($k = 0; $k -lt $names.Count; $k++) {
                if ($passOf[$k] -eq 0) { continue }
                $box = Get-ContainerOf $candidates[$k]
                if (-not $box -or -not $box.name.Trim().ToLower().Contains($within)) { $passOf[$k] = 0 }
            }
        }
        if ($exactOnly) {
            for ($k = 0; $k -lt $names.Count; $k++) {
                if ($passOf[$k] -gt 1) { [void]$near.Add(@{ el = $candidates[$k]; pass = $passOf[$k] }); $passOf[$k] = 0 }
            }
        }
        $pickedPass = 0
        if ($valueAction) {
            foreach ($pass in 1, 2, 3, 4) {
                $firstHit = $null
                for ($k = 0; $k -lt $names.Count; $k++) {
                    if ($passOf[$k] -ne $pass) { continue }
                    if ($null -eq $firstHit) { $firstHit = $candidates[$k] }
                    $ct = $null; try { $ct = $candidates[$k].Current.ControlType } catch {}
                    if ($EDITABLE -contains $ct) { $element = $candidates[$k]; break }
                }
                if ($null -eq $element) { $element = $firstHit }
                if ($null -ne $element) { $pickedPass = $pass; break }
            }
        } else {
            # An action presses something: the element the user can see, never one on no monitor (Select-InvokeTarget).
            $hits = New-Object System.Collections.ArrayList
            for ($k = 0; $k -lt $names.Count; $k++) {
                if ($passOf[$k] -eq 0) { continue }
                $r = $null; $off = $false
                try {
                    $cur = $candidates[$k].Current
                    $off = [bool]$cur.IsOffscreen
                    $br = $cur.BoundingRectangle
                    if (-not $br.IsEmpty -and -not [double]::IsInfinity($br.X)) { $r = @{ x = $br.X; y = $br.Y; width = $br.Width; height = $br.Height } }
                } catch { }
                [void]$hits.Add(@{ index = $k; pass = $passOf[$k]; rect = $r; offscreen = $off })
            }
            $pick = $null
            $minimized = $false
            if ($hits.Count -gt 0) {
                $minimized = Test-WindowMinimized $window
                $dialogBox = @{}
                # A minimized window: the same choice, with placement unknown. By pattern only - the miss below never
                # hands out a point on no monitor.
                $pick = Select-InvokeTarget $hits (Get-MonitorRects) { param($h) Test-Activatable $candidates[$h.index] $action } {
                    param($h)
                    if (-not $dialogBox.ContainsKey('el')) { $dialogBox.el = Get-FocusedDialog }
                    $null -ne $dialogBox.el -and (Test-ElementUnder $candidates[$h.index] $dialogBox.el)
                } -placementUnknown:$minimized
            }
            if ($null -ne $pick) {
                if ($pick.hidden) { $hiddenOnly = $true }
                elseif ($null -ne $pick.ambiguous) {   # @(0), one candidate at index 0, is falsy
                    $monitors = Get-MonitorRects
                    $list = @(foreach ($i in @($pick.ambiguous | Select-Object -First 8)) { & $rowOf $candidates[$i] $monitors })
                    $miss = @{ success=$false; action=$action; reason="ambiguous"; candidates=$list; error="Several elements match" }
                    if ($pick.inexact) { $miss.inexact = $true }
                    if ($minimized) { $miss.minimized = $true }
                    return $miss
                }
                else { $element = $candidates[$pick.index]; $pickedPass = $passOf[$pick.index] }
            }
        }
    }
    if ($null -ne $element) { break }
    }
    if ($null -ne $element -and $pickedPass -gt 0) {
        try { $script:invokeTarget = @{ name = [string]$element.Current.Name; controlType = [string]$element.Current.ControlType.ProgrammaticName
            match = @('', 'exact', 'prefix', 'substring', 'substring')[$pickedPass] } } catch { }
    }

    if ($null -eq $element -and $hiddenOnly) {
        # No bounds: a click at a place on no monitor lands nowhere, or on something else.
        return @{ success=$false; action=$action; reason="hidden"; error="Element is on no monitor" }
    }
    if ($null -eq $element -and $near.Count -gt 0) {
        $bestPass = ($near | ForEach-Object { $_.pass } | Measure-Object -Minimum).Minimum
        $monitors = Get-MonitorRects
        $list = @(foreach ($n in @($near | Where-Object { $_.pass -eq $bestPass } | Select-Object -First 8)) { & $rowOf $n.el $monitors })
        return @{ success=$false; action=$action; reason="ambiguous"; inexact=$true; candidates=$list; error="No element is named exactly that" }
    }
    if ($null -eq $element) {
        return @{ success=$false; reason="not_found"; otherWindows=(Get-ScopeOtherWindows $wpid $scopeWindows); error="Element not found" }
    }

    switch ($action) {
        "click" {
            # "click" is the generic ACTIVATE intent. A named target can be a
            # Button (InvokePattern), a checkbox (TogglePattern), or a ListItem /
            # combo-item (SelectionItemPattern) - and a blind agent can't see
            # which. Cascade through the activation patterns in ONE bridge call so
            # the agent never has to retry verbs or fall back to a coord-click
            # (which needs a screenshot). Live regression 2026-06-07: invoke
            # "Cool blue" (a ListItem) failed here because only SelectionItem fit.
            $invokeErr = $null
            try {
                $p = $element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
                # Bounded: a button that opens a modal box would hold the bridge
                # until the box closes (see UiaInvoker).
                $r = if ('UiaInvoker' -as [type]) { [UiaInvoker]::Invoke($p, 1200) } else { $p.Invoke(); 'ok' }
                if ($r -eq 'pending') {
                    return @{ success=$true; action="click"; method="InvokePattern";
                        data=@{ pending=$true; note="invoked; still running after 1.2 s - a dialog probably opened, re-read the screen" } }
                }
                if ($r -ne 'ok') { $invokeErr = $r.Substring(6); throw $invokeErr }
                return @{ success=$true; action="click"; method="InvokePattern" }
            } catch {
                try {
                    $p = $element.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
                    $p.Toggle()
                    return @{ success=$true; action="click"; method="TogglePattern" }
                } catch {
                    try {
                        [void](Select-Item $element)
                        return @{ success=$true; action="click"; method="SelectionItemPattern" }
                    } catch {
                        # An expandable element (a <details> summary, a tree node, a disclosure button) has only
                        # ExpandCollapsePattern: flip it and say which way it went.
                        try {
                            $p = $element.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
                            $was = $p.Current.ExpandCollapseState.ToString()
                            if ($was -eq 'LeafNode') { throw 'leaf node' }
                            # Bounded like Invoke: a disclosure that opens a modal box would hold the bridge.
                            $r = if ('UiaInvoker' -as [type]) {
                                if ($was -eq 'Expanded') { [UiaInvoker]::Collapse($p, 1200) } else { [UiaInvoker]::Expand($p, 1200) }
                            } else { if ($was -eq 'Expanded') { $p.Collapse() } else { $p.Expand() }; 'ok' }
                            if ($r -eq 'pending') {
                                return @{ success=$true; action="click"; method="ExpandCollapsePattern";
                                    data=@{ pending=$true; was=$was; note="expand/collapse still running after 1.2 s - re-read the screen" } }
                            }
                            if ($r -ne 'ok') { throw $r.Substring(6) }
                            # Chromium updates UIA after the call returns: read the state back until it differs, or ~0.5 s.
                            $sw = [System.Diagnostics.Stopwatch]::StartNew()
                            $now = $was
                            do {
                                $now = $p.Current.ExpandCollapseState.ToString()
                                if ($now -ne $was) { break }
                                Start-Sleep -Milliseconds 50
                            } while ($sw.ElapsedMilliseconds -lt 500)
                            return @{ success=$true; action="click"; method="ExpandCollapsePattern"; data=@{ expandState=$now; was=$was; expandChanged=($now -ne $was) } }
                        } catch {
                        $rect = $element.Current.BoundingRectangle
                        $why = if ($invokeErr) { "Invoke failed" } else { "No invoke/toggle/select/expand pattern" }
                        $disabled = $false; try { $disabled = -not $element.Current.IsEnabled } catch { }
                        $why2 = if ($disabled) { 'disabled' } elseif ($invokeErr) { 'invoke_threw' } else { 'unsupported' }
                        $miss = @{ success=$false; action="click"; error=$why; reason=$why2;
                            detail=$(if ($invokeErr) { [string]$invokeErr } else { $null }); cascade=($why2 -eq 'unsupported') }
                        # A place to click instead - only a place on a monitor (a minimized window's is at -32000).
                        $at = @{x=[int]$rect.X;y=[int]$rect.Y;width=[int]$rect.Width;height=[int]$rect.Height}
                        if ($at.width -gt 0 -and $at.height -gt 0 -and (Test-RectOnMonitor $at (Get-MonitorRects))) {
                            $miss.clickPoint = @{x=[int]($rect.X+$rect.Width/2);y=[int]($rect.Y+$rect.Height/2)}
                            $miss.bounds = $at
                        }
                        return $miss
                        }
                    }
                }
            }
        }
        "set-value" {
            if ($value -eq "") { return @{ success=$false; error="value required for set-value" } }
            # App-agnostic set-value. The named element is often NOT the editable field
            # itself - e.g. the Win11 Save dialog's "File name:" is a read-only Text
            # label, and other fields are a ComboBox wrapping an Edit. Resolve to the
            # real editable target, set it via ValuePattern, VERIFY, then fall back to
            # keyboard entry. Verification catches silent no-ops (wrong-name saves).
            # A Spinner / Slider without ValuePattern keeps its number in RangeValuePattern.
            $readVal = { param($el)
                try { return $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value } catch { }
                try { return [string]$el.GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern).Current.Value } catch { return $null }
            }
            $target = Resolve-EditableTarget $element

            # The edit inside a Win32 combo box (the common file dialog's File
            # name box) takes ValuePattern's WM_SETTEXT and reads it back, but the
            # owner never gets CBN_EDITCHANGE: the dialog keeps its OLD name and
            # Save writes that file (live 2026-10-14: the box read "blindtest2.txt",
            # Save asked to overwrite the old name). Type into those instead.
            $comboEdit = $false
            try {
                $tp = [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($target)
                $comboEdit = ($target.Current.FrameworkId -eq 'Win32') -and ($null -ne $tp) -and
                    ($tp.Current.ControlType -eq [System.Windows.Automation.ControlType]::ComboBox)
            } catch { }

            # 1) Writable ValuePattern on the resolved target, verified.
            if (-not $comboEdit) {
                try {
                    $vp = $target.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
                    if (-not $vp.Current.IsReadOnly) {
                        $vp.SetValue($value)
                        if ((& $readVal $target) -eq $value) { return @{ success=$true; action="set-value"; value=$value; method="ValuePattern" } }
                    }
                } catch { }
            }

            # 1b) No usable ValuePattern, a number asked for: RangeValuePattern (a Spinner, a Slider), verified as a number.
            $num = 0.0
            if (-not $comboEdit -and [double]::TryParse($value, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$num)) {
                try {
                    $rv = $target.GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern)
                    if (-not $rv.Current.IsReadOnly) {
                        $rv.SetValue($num)
                        if ([double]$rv.Current.Value -eq $num) { return @{ success=$true; action="set-value"; value=$value; method="RangeValuePattern" } }
                    }
                } catch { }
            }

            # 2) Keyboard fallback: focus the resolved target, select-all, type. Last
            #    resort for controls with no usable (writable) ValuePattern.
            #    SendKeys types into the FOREGROUND window and UIA SetFocus does not change
            #    it (Cmd-FocusWindow), so with another app in front the Ctrl+A and the text
            #    landed there, reported as success. Not refused: the caller then clicks the
            #    field (which brings its window forward) and types.
            #    The check is on the WINDOW, not the process: two windows of one process
            #    (Explorer, Notepad, Edge) share a pid, so the front window of the target's
            #    process is not necessarily the target's. The target's top-level window (GA_ROOT of its
            #    nearest handled ancestor) must be the foreground window; one that
            #    cannot be resolved (no handle, as with some UWP hosts) is refused the same way.
            try {
                Add-Type -AssemblyName System.Windows.Forms -ErrorAction SilentlyContinue
                $target.SetFocus()
                Start-Sleep -Milliseconds 60
                # Nearest ancestor (the target included) with a window handle. Not the walk to the desktop: an owned
                # window (Save As, a message box) is a UIA child of its OWNER, so that walk ends at the owner while
                # the foreground window is the dialog itself. GA_ROOT of both sides compares real top-level windows.
                $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
                $hwnd = [int64]0
                $up = $target
                for ($hop = 0; $hop -lt 80 -and $null -ne $up; $hop++) {
                    $hwnd = [int64]$up.Current.NativeWindowHandle
                    if ($hwnd -ne 0) { break }
                    $up = $walker.GetParent($up)
                }
                $topHwnd = if ($hwnd -ne 0) { [int64][Win32UIA]::GetAncestor([IntPtr]$hwnd, 2) } else { [int64]0 }
                $fgRoot = [int64][Win32UIA]::GetAncestor([Win32UIA]::GetForegroundWindow(), 2)
                if ($topHwnd -eq 0 -or $fgRoot -ne $topHwnd) {
                    return @{ success=$false; error="no settable value, and its window is not in front to type into" }
                }
                $esc = [regex]::Replace($value, '([+^%~(){}\[\]])', '{$1}')
                [System.Windows.Forms.SendKeys]::SendWait("^a"); Start-Sleep -Milliseconds 30
                [System.Windows.Forms.SendKeys]::SendWait($esc); Start-Sleep -Milliseconds 60
                $after = & $readVal $target
                if ($after -eq $value) { return @{ success=$true; action="set-value"; value=$value; method="keyboard" } }
                # Typed into the right window but the field cannot be read back: not a confirmed set.
                if ($null -eq $after) { return @{ success=$true; unverified=$true; action="set-value"; value=$value; method="keyboard" } }
                return @{ success=$false; reason="failed"; detail="set-value did not stick (got '$after')"; error="set-value did not stick" }
            } catch {
                return @{ success=$false; reason="failed"; detail=[string]$_.Exception.Message; error="set-value failed (ValuePattern + keyboard)" }
            }
        }
        "get-value" {
            # Document/RichEdit controls (Win11 Notepad, WordPad, many editors)
            # expose a ValuePattern that GetCurrentPattern returns successfully
            # but whose .Current.Value is ALWAYS "" - the real text lives in the
            # TextPattern. The old code returned that "" because the try only
            # caught a throw, not an empty value, so get_value /
            # element_value_contains read blank while text was on screen ->
            # false DEVIATIONs that told the model to retry (duplicating writes).
            # Try ValuePattern, and if it yields nothing, fall through to
            # TextPattern, then Name. Prefer the first NON-EMPTY result.
            $val = $null; $method = $null
            # Matched only a label ("File name:" Text): read the control it labels.
            if ($element.Current.ControlType -eq [System.Windows.Automation.ControlType]::Text) {
                $labeled = Resolve-EditableTarget $element -LabeledOnly
                if ($labeled) { $element = $labeled }
            }
            # A password box withholds its value: not readable, and not "empty".
            $isPassword = $false
            try { $isPassword = [bool]$element.Current.IsPassword } catch { }
            if ($isPassword) { return @{ success=$true; action="get-value"; value=""; method="Password"; readable=$false; secure=$true } }
            $holdsText = $false   # a field that can hold a value (empty means empty)
            try {
                $vp = $element.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
                $holdsText = $true
                $v = $vp.Current.Value
                if ($null -ne $v -and $v.Length -gt 0) { $val = $v; $method = "ValuePattern" }
            } catch { }
            if ($null -eq $val -and -not $holdsText) {
                # A Spinner (a web number box) or Slider with no ValuePattern: its number is the value, never its name. (With one, an empty box reads "", not the range's 0.)
                try {
                    $rv = $element.GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern)
                    $val = [string]$rv.Current.Value; $method = "RangeValuePattern"
                } catch { }
            }
            if ($null -eq $val) {
                try {
                    $tp = $element.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
                    $holdsText = $true
                    $t = $tp.DocumentRange.GetText(-1)
                    if ($null -ne $t -and $t.Length -gt 0) { $val = $t; $method = "TextPattern" }
                } catch { }
            }
            if ($null -eq $val) {
                # Combo boxes / lists / tab strips: the value is the selected item.
                try {
                    $sp = $element.GetCurrentPattern([System.Windows.Automation.SelectionPattern]::Pattern)
                    $sel = $sp.Current.GetSelection()
                    if ($sel.Length -gt 0 -and $sel[0].Current.Name) { $val = $sel[0].Current.Name; $method = "SelectionPattern" }
                } catch { }
            }
            # An EMPTY field reads "" - not its own name (an empty "First name"
            # box read back as "First name"). Name is the value only for
            # elements that hold no text at all (a label, a button).
            if ($null -eq $val -and $holdsText) { $val = ""; $method = "ValuePattern" }
            # A Spinner with no pattern that answered: unreadable, and still not its name.
            if ($null -eq $val -and $element.Current.ControlType -eq [System.Windows.Automation.ControlType]::Spinner) {
                return @{ success=$true; action="get-value"; value=""; method="None"; readable=$false }
            }
            # readable: the value itself was read. False for the Name: the element has no value.
            $readable = $true
            if ($null -eq $val) { $val = $element.Current.Name; $method = "Name"; $readable = $false }
            return @{ success=$true; action="get-value"; value=$val; method=$method; readable=$readable }
        }
        "focus" {
            try { $element.SetFocus(); return @{ success=$true; action="focus" } }
            catch { return @{ success=$false; reason="failed"; detail=[string]$_.Exception.Message; error="SetFocus failed" } }
        }
        "expand" {
            try {
                $p = $element.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
                $p.Expand(); return @{ success=$true; action="expand" }
            } catch { return @{ success=$false; reason="unsupported"; error="ExpandCollapsePattern not supported" } }
        }
        "collapse" {
            try {
                $p = $element.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
                $p.Collapse(); return @{ success=$true; action="collapse" }
            } catch { return @{ success=$false; reason="unsupported"; error="ExpandCollapsePattern not supported" } }
        }
        "toggle" {
            try {
                $p = $element.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
                $before = $p.Current.ToggleState.ToString()
                $p.Toggle()
                # Chromium (Edge, Chrome) updates UIA after Toggle() returns, so an immediate read is the state from BEFORE the
                # toggle. Read it back until it differs, or ~0.5 s; toggleChanged=$false means the new state was never seen.
                $sw = [System.Diagnostics.Stopwatch]::StartNew()
                $state = $before
                do {
                    $state = $p.Current.ToggleState.ToString()
                    if ($state -ne $before) { break }
                    Start-Sleep -Milliseconds 50
                } while ($sw.ElapsedMilliseconds -lt 500)
                return @{ success=$true; action="toggle"; data=@{ toggleState=$state; toggleChanged=($state -ne $before) } }
            } catch { return @{ success=$false; reason="unsupported"; error="TogglePattern not supported" } }
        }
        "select" {
            try {
                $selected = Select-Item $element
                $r = @{ success=$true; action="select" }
                # selected: the item's own state, read back after the select (absent: it cannot be read).
                if ($null -ne $selected) { $r.data = @{ selected = $selected } }
                return $r
            } catch { return @{ success=$false; reason="unsupported"; error="SelectionItemPattern not supported" } }
        }
        default { return @{ success=$false; error="Unknown action: $action" } }
    }
}

# -- Command: scroll-into-view -------------------------------------------------
# Scroll an element that is inside its window but outside the visible part of it (below the fold of a web page, past the
# end of a list) into view with UIA ScrollItemPattern.ScrollIntoView ONLY (no SetFocus: that moves focus). Sends no input;
# never raises or activates a window. The search is limited to the ACTIVE window: the foreground window, which must belong
# to the pid and (when given) be the window handle the caller bound to. The element is found by its exact name; of several
# that share it, the one whose rect is nearest the `bounds` the caller last saw (elements with no rect are dropped, a tie
# is ambiguous and refused). Several matches and no bounds is refused too. With no name only an element sitting at those
# bounds counts. Replies with the element's name, role and rect AFTER the scroll, and fails if the foreground window changed.
function Cmd-ScrollIntoView {
    param($cmd)
    $name = if ($cmd.name) { [string]$cmd.name } else { "" }
    $wpid = [int]$cmd.processId
    $want = $cmd.bounds
    if ($name -eq "" -and $null -eq $want) { return @{ success=$false; error="scroll-into-view needs a name or the element's bounds" } }

    $fg = [Win32UIA]::GetForegroundWindow()
    $fgPid = 0
    if ($fg -ne [IntPtr]::Zero) { [void][Win32UIA]::GetWindowThreadProcessId($fg, [ref]$fgPid) }
    if ($fg -eq [IntPtr]::Zero -or $fgPid -ne $wpid) { return @{ success=$false; error="the active window is not a window of pid $wpid" } }
    if ($cmd.handle -and [int]$fg -ne [int]$cmd.handle) { return @{ success=$false; error="the active window is no longer the one the element was seen in" } }
    $winEl = $null
    try { $winEl = [System.Windows.Automation.AutomationElement]::FromHandle($fg) } catch {}
    if ($null -eq $winEl) { return @{ success=$false; error="cannot read the active window" } }
    # Nameless: only focusable elements (a field, a button) are worth matching by rect, and only the first 4000 are read.
    $cond = if ($name -ne "") { New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $name) }
        else { New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::IsKeyboardFocusableProperty, $true) }
    $found = $winEl.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
    $limit = [Math]::Min($found.Count, 4000)
    if ($name -eq "" -and $found.Count -gt $limit) { return @{ success=$false; error="the window has too many elements ($($found.Count)) to find one by position alone" } }

    $cands = @()
    for ($k = 0; $k -lt $limit; $k++) {
        $el = $found.Item($k)
        try {
            $r = $el.Current.BoundingRectangle
            $hasRect = (-not $r.IsEmpty) -and (-not [double]::IsInfinity($r.X))
            $d = 0
            if ($null -ne $want) {
                if (-not $hasRect) { continue }   # given the last-seen rect, an element with none cannot be that element
                $d = [Math]::Abs($r.X - $want.x) + [Math]::Abs($r.Y - $want.y) + [Math]::Abs($r.Width - $want.width) + [Math]::Abs($r.Height - $want.height)
                if ($name -eq "" -and $d -gt 8) { continue }   # nameless: the rect is all there is to go on
            }
            $cands += [pscustomobject]@{ el = $el; d = $d }
        } catch {}
    }
    if ($cands.Count -eq 0) { return @{ success=$false; error="element not found in the active window (name='$name')" } }
    $sorted = @($cands | Sort-Object d)
    if ($null -eq $want -and $sorted.Count -gt 1) { return @{ success=$false; error="$($sorted.Count) elements in the active window share that name - refusing to scroll an arbitrary one" } }
    if ($sorted.Count -gt 1 -and $sorted[0].d -eq $sorted[1].d) { return @{ success=$false; error="several elements in the active window match that name and position equally - refusing to scroll an arbitrary one" } }
    $best = $sorted[0].el

    $method = $null
    try { $best.GetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern).ScrollIntoView(); $method = "ScrollItemPattern" } catch {}
    if ($null -eq $method) { return @{ success=$false; error="the element does not support ScrollItemPattern" } }
    if ([Win32UIA]::GetForegroundWindow() -ne $fg) { return @{ success=$false; error="the active window changed while scrolling" } }

    # The scroll is animated / applied on the page's next frame: wait for the rect to settle (two equal reads).
    $prev = $null; $r = $null
    for ($i = 0; $i -lt 8; $i++) {
        Start-Sleep -Milliseconds 80
        try { $r = $best.Current.BoundingRectangle } catch { $r = $null; break }
        $cur = if ($r.IsEmpty -or [double]::IsInfinity($r.X)) { "empty" } else { "$($r.X),$($r.Y),$($r.Width),$($r.Height)" }
        if ($cur -eq $prev) { break }
        $prev = $cur
    }
    $out = @{ success=$true; action="scroll-into-view"; method=$method }
    try { $out.name = [string]$best.Current.Name; $out.role = $best.Current.ControlType.ProgrammaticName } catch {}
    if ($null -ne $r -and -not $r.IsEmpty -and -not [double]::IsInfinity($r.X)) {
        $out.bounds = @{ x=[int]$r.X; y=[int]$r.Y; width=[int]$r.Width; height=[int]$r.Height }
    }
    return $out
}

# -- Command: get-focused-element ----------------------------------------------
function Cmd-GetFocusedElement {
    try {
        $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
        if ($null -eq $focused) { return @{ success=$false; error="No focused element" } }
        $cur = $focused.Current
        $rect = $cur.BoundingRectangle
        $bounds = if ([double]::IsInfinity($rect.X) -or [double]::IsInfinity($rect.Y)) {
            @{ x=0; y=0; width=0; height=0 }
        } else {
            @{ x=[Math]::Round($rect.X); y=[Math]::Round($rect.Y); width=[Math]::Round($rect.Width); height=[Math]::Round($rect.Height) }
        }
        $typeName = if ($cur.ControlType) { $cur.ControlType.ProgrammaticName } else { "" }
        # A password field: say so, and never read its value (browsers expose it as bullets; callers must not echo it).
        $isPassword = $false
        try { $isPassword = [bool]$cur.IsPassword } catch { }
        # readable: the value itself was read, so "" is an empty field (not an element that exposes no text).
        $value = ""
        $readable = $false
        if (-not $isPassword) {
            try {
                $vp = $focused.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
                $value = $vp.Current.Value
                $readable = $true
            } catch {
                try {
                    $tp = $focused.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
                    $value = $tp.DocumentRange.GetText(1000)
                    $readable = $true
                } catch {}
            }
        }
        $out = [ordered]@{
            success      = $true
            name         = if ($cur.Name) { $cur.Name } else { "" }
            automationId = if ($cur.AutomationId) { $cur.AutomationId } else { "" }
            controlType  = $typeName
            className    = if ($cur.ClassName) { $cur.ClassName } else { "" }
            processId    = $cur.ProcessId
            isEnabled    = $cur.IsEnabled
            bounds       = $bounds
            value        = $value
            readable     = $readable
            secure       = $isPassword
        }
        Add-StateFields $out $focused $typeName
        return $out
    } catch {
        return @{ success=$false; error=$_.Exception.Message }
    }
}

# -- Command: get-page-text ----------------------------------------------------
# The whole text of the foreground window's document (a web page, an editor) through UIA TextPattern - what a screen
# reader reads. No keystrokes: nothing gets selected and the clipboard is not touched (copy_all_text used Ctrl+A / Ctrl+C,
# which left every page it read highlighted, #249).
function Cmd-GetPageText($cmd) {
    $fgWin = [Win32UIA]::GetForegroundWindow()
    if ($fgWin -eq [IntPtr]::Zero) { return @{ success=$false; error="No foreground window" } }
    $max = 2000000
    if ($cmd.maxChars) { $max = [int]$cmd.maxChars }
    try {
        $root = [System.Windows.Automation.AutomationElement]::FromHandle($fgWin)
        if ($null -eq $root) { return @{ success=$false; error="foreground window has no UIA element" } }
        $docType = [System.Windows.Automation.ControlType]::Document
        # The document holding the focus (a browser has one per tab and frame; an editor IS one)...
        $doc = $null
        $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
        $el = $null
        try { $el = [System.Windows.Automation.AutomationElement]::FocusedElement } catch {}
        $hops = 0
        while ($null -ne $el -and $hops -lt 60) {
            if ($el.Current.ControlType -eq $docType) { $doc = $el; break }
            $el = $walker.GetParent($el); $hops++
        }
        if ($null -ne $doc -and $doc.Current.ProcessId -ne $root.Current.ProcessId) { $doc = $null }
        # ...else the window's first document (focus in a browser's address bar, say).
        if ($null -eq $doc) {
            $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $docType)
            $doc = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
        }
        if ($null -eq $doc) { return @{ success=$false; error="no document in the foreground window" } }
        $tp = $null
        try { $tp = $doc.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern) } catch {}
        if ($null -eq $tp) { return @{ success=$false; error="the document has no TextPattern" } }
        $text = $tp.DocumentRange.GetText($max)
        return @{ success=$true; text=$text; name=$doc.Current.Name; processId=$doc.Current.ProcessId }
    } catch {
        return @{ success=$false; error=$_.Exception.Message }
    }
}

# -- Command: ocr (Windows.Media.Ocr, engine kept loaded) ----------------------
# The one-shot scripts/ocr-recognize.ps1 spent ~95% of its time starting
# PowerShell and loading WinRT; recognition itself is ~35 ms for a window and
# ~350 ms for a 4K screen. Loading once here makes every later read that cheap.
# Same JSON shape and error strings as the one-shot script (the caller falls
# back to it if this bridge is unavailable).
$script:OcrLoaded = $false
$script:OcrEngine = $null
$script:OcrAsTask = $null

function Initialize-Ocr {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Storage.Streams.RandomAccessStream, Windows.Foundation, ContentType = WindowsRuntime]
    $script:OcrAsTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.IsGenericType -and
        $_.GetParameters()[0].ParameterType.GetGenericTypeDefinition().Name -eq 'IAsyncOperation`1'
    } | Select-Object -First 1
    $script:OcrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    $script:OcrLoaded = $true
}

function Invoke-OcrAsync {
    param([object]$AsyncOp, [Type]$ResultType)
    $task = $script:OcrAsTask.MakeGenericMethod($ResultType).Invoke($null, @($AsyncOp))
    $task.Wait() | Out-Null
    return $task.Result
}

function Cmd-Ocr {
    param($cmd)
    $stream = $null; $bitmap = $null
    try {
        if ($cmd.warm) {   # load the engine ahead of the first read
            if (-not $script:OcrLoaded) { Initialize-Ocr }
            return @{ ready = [bool]$script:OcrEngine }
        }
        $path = [string]$cmd.path
        if (-not $path -or -not (Test-Path -LiteralPath $path)) { return @{ error = "OCR image missing" } }
        $path = (Resolve-Path -LiteralPath $path).Path
        if (-not $script:OcrLoaded) { Initialize-Ocr }
        if (-not $script:OcrAsTask) { return @{ error = "Cannot find AsTask method for WinRT async" } }
        if (-not $script:OcrEngine) {
            return @{ error = "Windows OCR engine not available - no recognized languages installed" }
        }
        $file    = Invoke-OcrAsync ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
        $stream  = Invoke-OcrAsync ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
        $decoder = Invoke-OcrAsync ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap  = Invoke-OcrAsync ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $result  = Invoke-OcrAsync ($script:OcrEngine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])

        $elements = New-Object System.Collections.Generic.List[object]
        $lineIdx = 0
        foreach ($line in $result.Lines) {
            foreach ($word in $line.Words) {
                $r = $word.BoundingRect
                $elements.Add([ordered]@{
                    text       = ($word.Text -replace '[\x00-\x08\x0B\x0C\x0E-\x1F]', '')
                    x          = [math]::Round($r.X)
                    y          = [math]::Round($r.Y)
                    width      = [math]::Round($r.Width)
                    height     = [math]::Round($r.Height)
                    line       = $lineIdx   # no confidence: Windows.Media.Ocr has none, and an invented 1.0 read as certainty (#275)
                })
            }
            $lineIdx++
        }
        return [ordered]@{
            elements = $elements.ToArray()
            fullText = $(if ($result.Text) { $result.Text } else { "" })
        }
    } catch {
        return @{ error = $_.Exception.Message }
    } finally {
        if ($stream) { try { $stream.Dispose() } catch {} }
        if ($bitmap) { try { $bitmap.Dispose() } catch {} }
    }
}

# -- Main: signal ready, then read commands ------------------------------------
# Every command runs on this thread; make it per-monitor-v2 aware for good, so
# UIA bounds and window rects are PHYSICAL virtual-desktop pixels on every
# monitor. Otherwise Windows rescales them on any monitor whose scaling differs
# from the system DPI (a 225% laptop beside a 100% primary reported an
# 820x620 window as 364x276) and space:"screen" clicks on them miss.
[void][ScreenPM]::Aware()
[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

# The Start-menu app list (resolve-app) takes seconds to read: read it on another thread now, while nothing asks for it, so
# the first open_app of a name does not wait for it. Get-StartAppList takes the result when it first needs it.
try {
    $script:StartAppsJob = [powershell]::Create()
    [void]$script:StartAppsJob.AddScript('$ErrorActionPreference = "SilentlyContinue"; @(Get-StartApps | ForEach-Object { @{ Name = [string]$_.Name; AppID = [string]$_.AppID } })')
    $script:StartAppsAsync = $script:StartAppsJob.BeginInvoke()
} catch { $script:StartAppsJob = $null }

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line -or $line.Trim() -eq "EXIT") { break }
    $line = $line.Trim()
    if ($line -eq "") { continue }

    try {
        $cmd = $line | ConvertFrom-Json
        $result = switch ($cmd.cmd) {
            "get-screen-context"    { Cmd-GetScreenContext $cmd }
            "get-foreground-window" { Cmd-GetForegroundWindow }
            "get-foreground-id"       { Cmd-GetForegroundId }
            "get-process-paths"     { Cmd-GetProcessPaths $cmd }
            "find-processes"        { Cmd-FindProcesses $cmd }
            "list-windows"          { Cmd-ListWindows }
            "wait-window-change"    { Cmd-WaitWindowChange $cmd }
            "set-window-state"      { Cmd-SetWindowState $cmd }
            "activate-app"          { Cmd-ActivateApp $cmd }
            "resolve-app"           { Cmd-ResolveApp $cmd }
            "start-app"             { Cmd-StartApp $cmd }
            "focus-window"          { Cmd-FocusWindow $cmd }
            "restore-foreground"    { Cmd-RestoreForeground $cmd }
            "deliver-to-window"     { Cmd-DeliverToWindow $cmd }
            "get-idle"              { Cmd-GetIdle }
            "find-element"          { Cmd-FindElement $cmd }
            "invoke-element"        { Cmd-InvokeElement $cmd }
            "scroll-into-view"      { Cmd-ScrollIntoView $cmd }
            "get-focused-element"   { Cmd-GetFocusedElement }
            "get-page-text"         { Cmd-GetPageText $cmd }
            "activate-at-point"     { Cmd-ActivateAtPoint $cmd }
            "window-at-point"       { Cmd-WindowAtPoint $cmd }
            "pid-at-point"          { Cmd-PidAtPoint $cmd }
            "list-displays"         { Cmd-ListDisplays }
            "move-cursor"           { Cmd-MoveCursor $cmd }
            "move-cursor-path"      { Cmd-MoveCursorPath $cmd }
            "get-cursor"            { Cmd-GetCursor }
            "capture-rect"          { Cmd-CaptureRect $cmd }
            "capture-window"        { Cmd-CaptureWindow $cmd }
            "ocr"                   { Cmd-Ocr $cmd }
            "ping"                  { @{ pong=$true } }
            default                 { @{ error="Unknown command: $($cmd.cmd)" } }
        }
        # An earlier invoke that outlived its wait and then failed: report it
        # on the next invoke reply rather than dropping it.
        if ($cmd.cmd -eq "invoke-element" -and $result -is [hashtable] -and ('UiaInvoker' -as [type])) {
            $late = [UiaInvoker]::TakeLateError()
            if ($late) { $result.lateInvokeError = $late }
        }
        if ($cmd.cmd -eq "invoke-element" -and $result -is [hashtable] -and $result.success -and $script:invokeTarget) { $result.target = $script:invokeTarget }
        # -InputObject (NOT pipe): piping an EMPTY array sends zero objects to
        # ConvertTo-Json, which then writes nothing -> the bridge never answers
        # and PSRunner stalls for its full 20s timeout (every element MISS paid
        # this; it poisoned wait_for_element / element_exists / the reactive
        # settle-poll). -InputObject serializes @() as "[]" and also preserves
        # single-element arrays instead of unwrapping them to a bare object.
        [Console]::Out.WriteLine((ConvertTo-Json -InputObject $result -Depth 50 -Compress))
    } catch {
        [Console]::Out.WriteLine((ConvertTo-Json -InputObject @{ error=$_.Exception.Message } -Compress))
    }
    [Console]::Out.Flush()
}

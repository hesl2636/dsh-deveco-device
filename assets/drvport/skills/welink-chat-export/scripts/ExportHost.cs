using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

class ExportHost {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool SetDllDirectory(string path);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr LoadLibrary(string path);
    [DllImport("kernel32.dll", CharSet = CharSet.Ansi, SetLastError = true)]
    static extern IntPtr GetProcAddress(IntPtr module, string name);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    delegate int Cb(IntPtr msg);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    delegate int StartupFn(IntPtr json);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    delegate int CallBackFn(Cb cb);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    delegate int ShutdownFn();

    static Cb _cb;
    static int _hits;
    static int _error = -1;
    static bool _done;
    static string _last = "";
    static readonly object _gate = new object();

    static string FromUtf8(IntPtr p) {
        if (p == IntPtr.Zero) return "";
        int n = 0;
        while (Marshal.ReadByte(p, n) != 0 && n < 200000) n++;
        if (n == 0) return "";
        byte[] buf = new byte[n];
        Marshal.Copy(p, buf, 0, n);
        return Encoding.UTF8.GetString(buf);
    }

    static int OnCb(IntPtr p) {
        string s = FromUtf8(p);
        lock (_gate) {
            _hits++;
            _last = s;
            if (s.IndexOf("\"errorCode\" : 0", StringComparison.Ordinal) < 0
                && s.IndexOf("\"errorCode\":0", StringComparison.Ordinal) < 0
                && s.IndexOf("\"errorCode\"", StringComparison.Ordinal) >= 0) {
                _error = 1;
            }
            if (s.IndexOf("\"status\" : 4", StringComparison.Ordinal) >= 0
                || s.IndexOf("\"status\":4", StringComparison.Ordinal) >= 0) {
                _done = true;
                _error = 0;
            }
        }
        Console.WriteLine("CB " + s);
        return 0;
    }

    static int Main(string[] args) {
        string welink = args[0];
        string dll = args[1];
        string jsonPath = args[2];
        string logPath = args[3];
        int waitSec = int.Parse(args[4]);
        string path = Environment.GetEnvironmentVariable("PATH") ?? "";
        Environment.SetEnvironmentVariable("PATH", welink + ";" + Path.GetDirectoryName(dll) + ";" + path);
        SetDllDirectory(welink);
        IntPtr h = LoadLibrary(dll);
        if (h == IntPtr.Zero) {
            Console.WriteLine("LoadLibrary failed " + Marshal.GetLastWin32Error());
            return 2;
        }
        StartupFn startup = (StartupFn)Marshal.GetDelegateForFunctionPointer(GetProcAddress(h, "Startup"), typeof(StartupFn));
        CallBackFn setcb = (CallBackFn)Marshal.GetDelegateForFunctionPointer(GetProcAddress(h, "CallBack"), typeof(CallBackFn));
        ShutdownFn shutdown = (ShutdownFn)Marshal.GetDelegateForFunctionPointer(GetProcAddress(h, "Shutdown"), typeof(ShutdownFn));
        _cb = new Cb(OnCb);
        int cbr = setcb(_cb);
        Console.WriteLine("CallBack " + cbr);
        string json = File.ReadAllText(jsonPath, Encoding.UTF8);
        byte[] bytes = Encoding.UTF8.GetBytes(json + "\0");
        IntPtr mem = Marshal.AllocHGlobal(bytes.Length);
        Marshal.Copy(bytes, 0, mem, bytes.Length);
        int rc = startup(mem);
        Console.WriteLine("Startup " + rc);
        if (rc != 0) return 3;
        DateTime deadline = DateTime.UtcNow.AddSeconds(waitSec);
        int stable = 0;
        int prev = -1;
        while (DateTime.UtcNow < deadline) {
            Thread.Sleep(400);
            int hits;
            bool done;
            int err;
            lock (_gate) { hits = _hits; done = _done; err = _error; }
            if (done) break;
            if (err > 0 && hits == prev) break;
            if (hits == prev) stable++; else stable = 0;
            prev = hits;
            if (hits > 0 && stable >= 8 && err >= 0) break;
        }
        try { shutdown(); } catch (Exception ex) { Console.WriteLine("shutdown " + ex.Message); }
        int exit = _done ? 0 : 1;
        File.WriteAllText(logPath, "startup=" + rc + "\nhits=" + _hits + "\nexit=" + exit + "\nlast=" + _last + "\n", Encoding.UTF8);
        Console.WriteLine("DONE hits=" + _hits + " exit=" + exit);
        return exit;
    }
}

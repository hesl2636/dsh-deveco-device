using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

class RekeyHost {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool SetDllDirectory(string path);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr LoadLibrary(string path);
    [DllImport("kernel32.dll", CharSet = CharSet.Ansi, SetLastError = true)]
    static extern IntPtr GetProcAddress(IntPtr module, string name);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    delegate int OpenFn(IntPtr filename, out IntPtr db);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    delegate int KeyFn(IntPtr db, IntPtr key, int nKey);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    delegate int ExecFn(IntPtr db, IntPtr sql, IntPtr cb, IntPtr arg, out IntPtr err);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    delegate int CloseFn(IntPtr db);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    delegate int RekeyFn(IntPtr db, IntPtr key, int nKey);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    delegate IntPtr ErrmsgFn(IntPtr db);

    static string CStr(IntPtr p) {
        if (p == IntPtr.Zero) return "";
        int n = 0;
        while (Marshal.ReadByte(p, n) != 0 && n < 500) n++;
        byte[] b = new byte[n];
        Marshal.Copy(p, b, 0, n);
        return Encoding.UTF8.GetString(b);
    }

    static IntPtr Bytes(byte[] b) {
        IntPtr m = Marshal.AllocHGlobal(b.Length);
        Marshal.Copy(b, 0, m, b.Length);
        return m;
    }

    static int Main(string[] args) {
        string welink = args[0];
        string dll = args[1];
        string dbPath = args[2];
        string keyPath = args[3];
        SetDllDirectory(welink);
        IntPtr h = LoadLibrary(dll);
        if (h == IntPtr.Zero) {
            Console.WriteLine("load " + Marshal.GetLastWin32Error());
            return 2;
        }
        OpenFn open = (OpenFn)Marshal.GetDelegateForFunctionPointer(GetProcAddress(h, "sqlite3_open"), typeof(OpenFn));
        KeyFn key = (KeyFn)Marshal.GetDelegateForFunctionPointer(GetProcAddress(h, "sqlite3_key"), typeof(KeyFn));
        ExecFn exec = (ExecFn)Marshal.GetDelegateForFunctionPointer(GetProcAddress(h, "sqlite3_exec"), typeof(ExecFn));
        CloseFn close = (CloseFn)Marshal.GetDelegateForFunctionPointer(GetProcAddress(h, "sqlite3_close"), typeof(CloseFn));
        RekeyFn rekey = (RekeyFn)Marshal.GetDelegateForFunctionPointer(GetProcAddress(h, "sqlite3_rekey"), typeof(RekeyFn));
        ErrmsgFn errmsg = (ErrmsgFn)Marshal.GetDelegateForFunctionPointer(GetProcAddress(h, "sqlite3_errmsg"), typeof(ErrmsgFn));

        string hex = File.ReadAllText(keyPath, Encoding.ASCII).Trim();
        byte[] pass = Encoding.ASCII.GetBytes(hex);
        byte[] path = Encoding.UTF8.GetBytes(dbPath + "\0");
        IntPtr db;
        int rc = open(Bytes(path), out db);
        if (rc != 0 || db == IntPtr.Zero) {
            Console.WriteLine("open " + rc + " " + CStr(errmsg(db)));
            return 3;
        }
        rc = key(db, Bytes(pass), pass.Length);
        if (rc != 0) {
            Console.WriteLine("key " + rc + " " + CStr(errmsg(db)));
            close(db);
            return 4;
        }
        IntPtr err;
        byte[] q = Encoding.UTF8.GetBytes("SELECT count(*) FROM sqlite_master;\0");
        rc = exec(db, Bytes(q), IntPtr.Zero, IntPtr.Zero, out err);
        if (rc != 0) {
            Console.WriteLine("master " + rc + " " + CStr(err != IntPtr.Zero ? err : errmsg(db)));
            close(db);
            return 5;
        }
        rc = rekey(db, IntPtr.Zero, 0);
        string msg = CStr(errmsg(db));
        close(db);
        if (rc != 0) {
            Console.WriteLine("rekey " + rc + " " + msg);
            return 6;
        }
        Console.WriteLine("rekey ok");
        return 0;
    }
}

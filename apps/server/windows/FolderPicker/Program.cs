using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Text;

namespace Vertoria.FolderPicker
{
    [DataContract]
    public sealed class PickerResult
    {
        [DataMember(Name = "status", Order = 1)] public string Status { get; set; }
        [DataMember(Name = "path", Order = 2, EmitDefaultValue = false)] public string Path { get; set; }
        [DataMember(Name = "code", Order = 3, EmitDefaultValue = false)] public string Code { get; set; }
        [DataMember(Name = "message", Order = 4, EmitDefaultValue = false)] public string Message { get; set; }
        [DataMember(Name = "ownerStatus", Order = 5)] public string OwnerStatus { get; set; }
        [DataMember(Name = "ownerHwnd", Order = 6, EmitDefaultValue = false)] public string OwnerHwnd { get; set; }
    }

    internal static class NativeMethods
    {
        [DllImport("user32.dll")]
        internal static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool IsWindow(IntPtr hwnd);
    }

    [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IFileDialog
    {
        void Show(IntPtr owner);
        void SetFileTypes(uint count, IntPtr filters);
        void SetFileTypeIndex(uint index);
        void GetFileTypeIndex(out uint index);
        void Advise(IntPtr sink, out uint cookie);
        void Unadvise(uint cookie);
        void SetOptions(uint options);
        void GetOptions(out uint options);
        void SetDefaultFolder(IShellItem folder);
        void SetFolder(IShellItem folder);
        void GetFolder(out IShellItem folder);
        void GetCurrentSelection(out IShellItem item);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetFileName(out IntPtr name);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void GetResult(out IShellItem item);
        void AddPlace(IShellItem item, uint alignment);
        void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string extension);
        void Close(int result);
        void SetClientGuid(ref Guid guid);
        void ClearClientData();
        void SetFilter(IntPtr filter);
    }

    [ComImport, Guid("D57C7288-D4AD-4768-BE02-9D969532D960"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IFileOpenDialog : IFileDialog
    {
        void GetResults(out IntPtr items);
        void GetSelectedItems(out IntPtr items);
    }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IShellItem
    {
        void BindToHandler(IntPtr bindContext, ref Guid handler, ref Guid iid, out IntPtr result);
        void GetParent(out IShellItem parent);
        void GetDisplayName(uint nameType, out IntPtr name);
        void GetAttributes(uint mask, out uint attributes);
        void Compare(IShellItem other, uint hint, out int order);
    }

    internal static class Program
    {
        private const uint FosPickFolders = 0x20;
        private const uint FosForceFileSystem = 0x40;
        private const uint FosPathMustExist = 0x800;
        private const uint FosNoChangeDirectory = 0x8;
        private const uint SigdnFileSystemPath = 0x80058000;
        private const int ErrorCancelled = unchecked((int)0x800704C7);
        private static readonly Guid FileOpenDialogClassId = new Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7");

        [STAThread]
        private static int Main()
        {
            // Capture the active UI owner before COM initialization or any other focus-affecting work.
            IntPtr foreground = NativeMethods.GetForegroundWindow();
            bool validOwner = foreground != IntPtr.Zero && NativeMethods.IsWindow(foreground);
            IntPtr owner = validOwner ? foreground : IntPtr.Zero;
            string ownerStatus = validOwner ? "valid" : "fallback_null";
            PickerResult result;

            try { result = ShowFolderDialog(owner, ownerStatus); }
            catch (Exception)
            {
                result = new PickerResult { Status = "error", Code = "NATIVE_DIALOG_FAILED", Message = "Windows Common Item Dialog failed.", OwnerStatus = ownerStatus, OwnerHwnd = FormatHwnd(owner) };
            }

            try
            {
                var serializer = new DataContractJsonSerializer(typeof(PickerResult));
                using (Stream output = Console.OpenStandardOutput())
                {
                    serializer.WriteObject(output, result);
                    output.WriteByte((byte)'\n');
                    output.Flush();
                }
                return 0;
            }
            catch { return 2; }
        }

        private static PickerResult ShowFolderDialog(IntPtr owner, string ownerStatus)
        {
            IFileOpenDialog dialog = (IFileOpenDialog)Activator.CreateInstance(Type.GetTypeFromCLSID(FileOpenDialogClassId));
            try
            {
                uint options;
                dialog.GetOptions(out options);
                dialog.SetOptions(options | FosPickFolders | FosForceFileSystem | FosPathMustExist | FosNoChangeDirectory);
                dialog.SetTitle("Selecciona la carpeta del proyecto");
                try { dialog.Show(owner); }
                catch (COMException error)
                {
                    if (error.ErrorCode == ErrorCancelled)
                        return new PickerResult { Status = "cancelled", OwnerStatus = ownerStatus, OwnerHwnd = FormatHwnd(owner) };
                    if (owner == IntPtr.Zero || NativeMethods.IsWindow(owner)) throw;
                    owner = IntPtr.Zero;
                    ownerStatus = "fallback_null";
                    try { dialog.Show(owner); }
                    catch (COMException cancelled)
                    {
                        if (cancelled.ErrorCode != ErrorCancelled) throw;
                        return new PickerResult { Status = "cancelled", OwnerStatus = ownerStatus, OwnerHwnd = null };
                    }
                }

                IShellItem item;
                IntPtr path = IntPtr.Zero;
                try
                {
                    dialog.GetResult(out item);
                    item.GetDisplayName(SigdnFileSystemPath, out path);
                    string selected = Marshal.PtrToStringUni(path);
                    if (String.IsNullOrEmpty(selected) || !System.IO.Path.IsPathRooted(selected))
                        return new PickerResult { Status = "error", Code = "INVALID_SELECTED_PATH", Message = "The selected folder path is invalid.", OwnerStatus = ownerStatus, OwnerHwnd = FormatHwnd(owner) };
                    return new PickerResult { Status = "selected", Path = selected, OwnerStatus = ownerStatus, OwnerHwnd = FormatHwnd(owner) };
                }
                finally { if (path != IntPtr.Zero) Marshal.FreeCoTaskMem(path); }
            }
            finally { if (Marshal.IsComObject(dialog)) Marshal.FinalReleaseComObject(dialog); }
        }

        private static string FormatHwnd(IntPtr hwnd)
        {
            return hwnd == IntPtr.Zero ? null : "0x" + hwnd.ToInt64().ToString("X");
        }
    }
}

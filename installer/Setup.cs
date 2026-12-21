using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

class Setup {
    const string Id = "RELEASE_ID";

    static void Extract(string stage) {
        using (var file = File.OpenRead(Assembly.GetExecutingAssembly().Location)) {
            long start = file.Length - PAYLOAD_SIZE;
            file.Position = start;
            using (var hash = SHA256.Create()) {
                var digest = BitConverter.ToString(hash.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
                if (digest != "PAYLOAD_HASH") throw new InvalidDataException("Damaged installer. Download a fresh copy.");
            }
            file.Position = start;
            using (var reader = new BinaryReader(new GZipStream(file, CompressionMode.Decompress))) {
                while (true) {
                    int length = reader.ReadInt32(), size = reader.ReadInt32();
                    if (length == 0 && size == 0) break;
                    var name = Encoding.UTF8.GetString(reader.ReadBytes(length));
                    var path = Path.GetFullPath(Path.Combine(stage, name));
                    if (!path.StartsWith(stage + "\\", StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("Unexpected archive path.");
                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    byte[] data = reader.ReadBytes(size);
                    if (data.Length != size) throw new EndOfStreamException();
                    File.WriteAllBytes(path, data);
                }
            }
        }
    }

    static int Main(string[] args) {
        bool isolated = args.Length == 1 && args[0] == "--isolated";
        if (args.Length != 0 && !isolated) return 2;
        AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
        AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
        bool succeeded = false;
        var stage = Path.Combine(Path.GetTempPath(), "t3-" + Guid.NewGuid().ToString("N"));
        try {
            bool created;
            using (var mutex = new Mutex(true, @"Local\T3PstackSetup", out created)) {
                if (!created) throw new Exception("Another installer is running.");
                Console.WriteLine("Verifying and unpacking T3 pstack and the Windows worker sandbox...");
                Directory.CreateDirectory(stage);
                Extract(stage);
                var node = Path.Combine(stage, "node.exe");
                File.Copy(Path.Combine(stage, @"release\bin\node.exe"), node);
                var start = new ProcessStartInfo(node, @"release\installer\install.mjs " + Id + (isolated ? " --isolated" : ""));
                start.WorkingDirectory = stage;
                start.UseShellExecute = false;
                start.EnvironmentVariables.Remove("NODE_OPTIONS");
                start.EnvironmentVariables.Remove("NODE_PATH");
                using (var child = Process.Start(start)) {
                    child.WaitForExit();
                    succeeded = child.ExitCode == 0;
                    return child.ExitCode;
                }
            }
        } catch (Exception e) {
            Console.Error.WriteLine(e.Message);
            return 1;
        } finally {
            if (Directory.Exists(stage)) Directory.Delete(stage, true);
            if (!succeeded && !isolated && !Console.IsInputRedirected) {
                Console.WriteLine("Press Enter to close.");
                Console.ReadLine();
            }
        }
    }
}

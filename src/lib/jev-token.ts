/**
 * The password of Jev's door (its "crew bridge token"). Jev's start script makes
 * it and keeps it in Windows Credential Manager, so on Windows there is nothing
 * to set here: it is read from the same place Jev's own client reads it. A
 * CREW_BRIDGE_TOKEN in the environment wins. It is never logged or stored.
 */
import { execFile } from "node:child_process";

type Env = Record<string, string | undefined>;

const READ = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class DatumCredRead {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags; public uint Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten; public uint CredentialBlobSize;
    public IntPtr CredentialBlob; public uint Persist; public uint AttributeCount; public IntPtr Attributes;
    public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern bool CredRead(string target, uint type, uint reservedFlag, out IntPtr credentialPtr);
  [DllImport("advapi32.dll")] public static extern void CredFree(IntPtr cred);
}
"@
$ptr = [IntPtr]::Zero
if (-not [DatumCredRead]::CredRead('jev/CREW_BRIDGE_TOKEN', 1, 0, [ref]$ptr)) { exit 1 }
try {
  $c = [Runtime.InteropServices.Marshal]::PtrToStructure($ptr, [type][DatumCredRead+CREDENTIAL])
  if ($c.CredentialBlobSize -le 0) { exit 1 }
  $buf = New-Object byte[] $c.CredentialBlobSize
  [Runtime.InteropServices.Marshal]::Copy($c.CredentialBlob, $buf, 0, $c.CredentialBlobSize)
  if ($buf.Length -ge 2 -and $buf.Length % 2 -eq 0 -and $buf[1] -eq 0) { $s = [System.Text.Encoding]::Unicode.GetString($buf) } else { $s = [System.Text.Encoding]::UTF8.GetString($buf) }
  [Console]::Out.Write($s.TrimEnd([char]0))
} finally { [DatumCredRead]::CredFree($ptr) }
`;

function fromCredentialManager(): Promise<string> {
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", READ], { windowsHide: true, timeout: 10_000 }, (error, stdout) => {
      const token = error ? "" : stdout.replaceAll("\u0000", "").trim();
      // Anything else would not survive as a header value.
      resolve(/^[\x21-\x7e]+$/.test(token) ? token : "");
    });
  });
}

let kept = "";

/** The token, or "" when there is none; Jev then says no, and the desk says so. */
export async function jevToken(env: Env = process.env, read = process.platform === "win32" ? fromCredentialManager : async () => ""): Promise<string> {
  const own = (env.CREW_BRIDGE_TOKEN ?? "").trim();
  if (own) return own;
  kept ||= await read();
  return kept;
}

/** Jev refused the token: it may have made a new one, so read it again next time. */
export function forgetJevToken(): void {
  kept = "";
}

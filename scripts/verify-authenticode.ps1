param(
  [Parameter(Mandatory=$true)][string] $Path,
  [Parameter(Mandatory=$true)][ValidatePattern('^[0-9A-Fa-f]{64}$')][string] $Pin
)
$ErrorActionPreference = 'Stop'
$sig = Get-AuthenticodeSignature -LiteralPath $Path
if ($sig.Status -ne 'Valid' -or $sig.SignatureType -ne 'Authenticode' -or !$sig.SignerCertificate -or !$sig.TimeStamperCertificate) {
  throw 'A trusted, timestamped embedded Authenticode signature is required.'
}
$hash = [Security.Cryptography.SHA256]::Create()
try {
  $actual = [BitConverter]::ToString($hash.ComputeHash($sig.SignerCertificate.RawData)).Replace('-', '')
} finally { $hash.Dispose() }
if ($actual -ne $Pin) { throw 'Unexpected publisher certificate.' }

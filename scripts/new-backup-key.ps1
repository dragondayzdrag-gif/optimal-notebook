# Windows PowerShell 5.1. Создание отдельной закрытой папки до записи ключа.
$ErrorActionPreference = 'Stop'
$dir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'AutoLive-Recovery'
if (Test-Path -LiteralPath $dir) { throw 'Папка уже существует. Сохранённый ключ не заменён.' }
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true,$false)
$acl.SetOwner($sid)
$rule = [Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')
$acl.AddAccessRule($rule)
[IO.Directory]::CreateDirectory($dir,$acl) | Out-Null
function Assert-Private($path) {
    $info = Get-Item -LiteralPath $path -Force
    $permissions = Get-Acl -LiteralPath $path
    $rules = @($permissions.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
    if (($info.Attributes -band 1024) -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid) {
        throw 'Не удалось подтвердить права доступа.'
    }
}
Assert-Private $dir
$key = Join-Path $dir 'MyLive.key'
$bytes = New-Object byte[] 32
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try {
    $rng.GetBytes($bytes)
    $stream = [IO.File]::Open($key,'CreateNew','Write','None')
    try {
        $stream.Write($bytes,0,32)
        $stream.Flush($true)
    } finally { $stream.Dispose() }
    Assert-Private $key
    if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($key)) -cne [Convert]::ToBase64String($bytes)) { throw 'Ошибка проверки файла.' }
    (Get-Item -LiteralPath $key).IsReadOnly = $true
    Write-Host 'Ключ сохранён и проверен. Сделайте отдельную копию на защищённом носителе.'
} finally {
    $rng.Dispose()
    [Array]::Clear($bytes,0,32)
}

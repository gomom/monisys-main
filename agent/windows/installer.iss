; MoniSys Agent installer (Inno Setup 6.3+). Built by build_windows.ps1.
; Interactive: asks for the API URL and agent key.
; Silent:      MoniSysAgent-Setup-x.y.z.exe /VERYSILENT /SERVERURL=https://api.example.com /APIKEY=msk_...
; Upgrades keep the existing config unless /SERVERURL and /APIKEY are passed.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

[Setup]
AppId={{6C3F8A2E-4B1D-4F7A-9E5C-2D8B7A1F0C93}
AppName=MoniSys Agent
AppVersion={#AppVersion}
AppPublisher=MoniSys
DefaultDirName={autopf}\MoniSys Agent
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist
OutputBaseFilename=MoniSysAgent-Setup-{#AppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=MoniSys Agent
CloseApplications=force

[Dirs]
; Every user's agent reads the config; only administrators can change it.
Name: "{commonappdata}\MoniSys"; Permissions: users-readexec admins-full system-full

[Files]
Source: "..\dist\monisys-agent\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Registry]
; Start in every user's desktop session at logon (screenshots and window tracking need the
; interactive session; a Windows service would run in session 0 and see nothing).
Root: HKLM; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; \
  ValueName: "MoniSysAgent"; ValueData: """{app}\monisys-agent.exe"""; Flags: uninsdeletevalue

[Run]
Filename: "{app}\monisys-agent.exe"; Description: "Start the agent now"; Flags: nowait postinstall runasoriginaluser skipifsilent

[UninstallRun]
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM monisys-agent.exe"; Flags: runhidden; RunOnceId: "StopAgent"

[UninstallDelete]
Type: files; Name: "{commonappdata}\MoniSys\config.json"
Type: dirifempty; Name: "{commonappdata}\MoniSys"

[Code]
const
  UrlChars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~:/';
  KeyChars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_';

var
  ConfigPage: TInputQueryWizardPage;

function ConfigPath(): string;
begin
  Result := ExpandConstant('{commonappdata}\MoniSys\config.json');
end;

function OnlyChars(const S, Allowed: string): Boolean;
var
  I: Integer;
begin
  Result := Length(S) > 0;
  for I := 1 to Length(S) do
    if Pos(S[I], Allowed) = 0 then
    begin
      Result := False;
      Exit;
    end;
end;

// Returns '' when valid, otherwise an error message.
function ConfigError(const Url, Key: string): string;
begin
  Result := '';
  if not (((Pos('https://', Url) = 1) or (Pos('http://', Url) = 1)) and OnlyChars(Url, UrlChars)) then
    Result := 'Enter the API URL, for example https://api.monitor.example.com'
  else if not ((Pos('msk_', Key) = 1) and (Length(Key) >= 24) and OnlyChars(Key, KeyChars)) then
    Result := 'Enter the agent key from Admin > API Docs (it starts with msk_).';
end;

function NeedConfig(): Boolean;
begin
  // Ask on first install, or whenever values are passed on the command line.
  Result := (not FileExists(ConfigPath())) or (ExpandConstant('{param:SERVERURL|}') <> '');
end;

procedure InitializeWizard();
begin
  ConfigPage := CreateInputQueryPage(wpSelectDir, 'Server connection',
    'Where should this computer send monitoring data?',
    'Use the API URL of your MoniSys server and an agent key created in Admin > API Docs.');
  ConfigPage.Add('API URL:', False);
  ConfigPage.Add('Agent key:', False);
  ConfigPage.Values[0] := ExpandConstant('{param:SERVERURL|}');
  ConfigPage.Values[1] := ExpandConstant('{param:APIKEY|}');
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := (PageID = ConfigPage.ID) and not NeedConfig();
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Err: string;
begin
  Result := True;
  if (CurPageID = ConfigPage.ID) and NeedConfig() then
  begin
    Err := ConfigError(Trim(ConfigPage.Values[0]), Trim(ConfigPage.Values[1]));
    if Err <> '' then
    begin
      SuppressibleMsgBox(Err, mbError, MB_OK, IDOK);
      Result := False;
    end;
  end;
end;

// Also enforced for silent installs, where pages are never shown.
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if NeedConfig() then
    Result := ConfigError(Trim(ConfigPage.Values[0]), Trim(ConfigPage.Values[1]));
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Json: string;
begin
  if (CurStep = ssPostInstall) and NeedConfig() then
  begin
    // Values were restricted to URL/key characters above, so no JSON escaping is needed.
    Json := '{' + #13#10 +
            '  "server_url": "' + Trim(ConfigPage.Values[0]) + '",' + #13#10 +
            '  "api_key": "' + Trim(ConfigPage.Values[1]) + '"' + #13#10 +
            '}' + #13#10;
    if not SaveStringToFile(ConfigPath(), Json, False) then
      RaiseException('Could not write ' + ConfigPath());
  end;
end;

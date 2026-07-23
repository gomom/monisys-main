import { AppLayout } from "@/components/layout/AppLayout";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  BookOpen, Download, Terminal, Shield, Server, Key, Users,
  Apple, Code, FileText, Cpu, CheckCircle2, Copy, ExternalLink, Monitor,
  Package, HardDrive, Settings2, Chrome, Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { useState, useEffect } from "react";
import macAgentCode from "@/docs/macos-agent.py?raw";
import winAgentCode from "@/docs/windows-agent.py?raw";
import { useAuth } from "@/hooks/useAuth";
import { SUPABASE_URL } from "@/lib/runtime-config";

const copyCode = (text: string) => {
  navigator.clipboard.writeText(text);
  toast.success("Copied to clipboard");
};

const CodeBlock = ({ code, language }: { code: string; language?: string }) => (
  <div className="relative group">
    <pre className="glass-card rounded-lg p-4 overflow-x-auto text-sm font-mono text-foreground">
      <code>{code}</code>
    </pre>
    <button
      onClick={() => copyCode(code)}
      className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity flex h-7 w-7 items-center justify-center rounded-md bg-accent hover:bg-accent/80 text-muted-foreground"
    >
      <Copy className="h-3.5 w-3.5" />
    </button>
  </div>
);

const downloadFile = (filename: string, content: string, mime = "application/octet-stream") => {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
  toast.success(`${filename} downloaded`);
};

const downloadJson = (filename: string, content: string) =>
  downloadFile(filename, content, "application/json");

const DocsPage = () => {
  const { profile } = useAuth();
  const agentIngestUrl = `${SUPABASE_URL}/functions/v1/agent-ingest`;
  const companyIdPlaceholder = profile?.company_id || "YOUR-COMPANY-UUID";

  return (
    <AppLayout title="Documentation" subtitle="Setup guides and API reference">
      <Tabs defaultValue="install-mac" className="space-y-6">
        <TabsList className="flex-wrap h-auto gap-1">
          <TabsTrigger value="install-mac" className="gap-2">
            <Apple className="h-4 w-4" /> macOS Agent
          </TabsTrigger>
          <TabsTrigger value="install-win" className="gap-2">
            <Monitor className="h-4 w-4" /> Windows Agent
          </TabsTrigger>
          <TabsTrigger value="api" className="gap-2">
            <Code className="h-4 w-4" /> API Reference
          </TabsTrigger>
          <TabsTrigger value="config" className="gap-2">
            <Terminal className="h-4 w-4" /> Configuration
          </TabsTrigger>
          <TabsTrigger value="security" className="gap-2">
            <Shield className="h-4 w-4" /> Security
          </TabsTrigger>
          <TabsTrigger value="packaging" className="gap-2">
            <Package className="h-4 w-4" /> Packaging & Installers
          </TabsTrigger>
          <TabsTrigger value="config-gen" className="gap-2">
            <Settings2 className="h-4 w-4" /> Config Generator
          </TabsTrigger>
          <TabsTrigger value="chrome-ext" className="gap-2">
            <Chrome className="h-4 w-4" /> Chrome Extension
          </TabsTrigger>
        </TabsList>

        {/* macOS Agent Installation */}
        <TabsContent value="install-mac" className="space-y-6">
          <div className="glass-card rounded-xl p-6 space-y-6">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
                <Apple className="h-5 w-5 text-primary" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-foreground">macOS Agent Installation</h2>
                <p className="text-xs text-muted-foreground">Install the monitoring agent on macOS devices</p>
              </div>
              <Button
                size="sm"
                className="ml-auto gap-2"
                onClick={() => downloadFile("macos-agent.py", macAgentCode, "text/x-python")}
              >
                <Download className="h-4 w-4" /> Download macOS Agent
              </Button>
            </div>

            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">1</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Prerequisites</h3>
                  <ul className="text-sm text-muted-foreground space-y-1">
                    <li className="flex items-center gap-2"><CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" /> macOS 12.0 (Monterey) or later</li>
                    <li className="flex items-center gap-2"><CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" /> Python 3.9 or later</li>
                    <li className="flex items-center gap-2"><CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" /> Admin privileges for installation</li>
                    <li className="flex items-center gap-2"><CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" /> Network connectivity to the monitoring server</li>
                  </ul>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">2</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Install Python Dependencies</h3>
                  <CodeBlock code={`pip3 install requests pyobjc-framework-Quartz psutil Pillow watchdog`} />
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">3</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Generate a Fixed Device ID</h3>
                  <p className="text-sm text-muted-foreground">
                    Each device needs a <strong>unique, persistent ID</strong> that stays the same across reboots. Run this command to generate one based on the hardware serial number:
                  </p>
                  <CodeBlock code={`# Generate a fixed device ID from hardware UUID (macOS)
DEVICE_ID=$(ioreg -d2 -c IOPlatformExpertDevice | awk -F'"' '/IOPlatformUUID/{print $4}' | tr '[:upper:]' '[:lower:]' | cut -c1-12)
echo "Your Device ID: mac-$DEVICE_ID"

# Alternative: use serial number
DEVICE_ID=$(system_profiler SPHardwareDataType | awk '/Serial Number/{print $NF}')
echo "Your Device ID: mac-$DEVICE_ID"

# Fallback: hostname + username (less unique)
DEVICE_ID="$(hostname | tr '[:upper:]' '[:lower:]')-$(whoami)"
echo "Your Device ID: $DEVICE_ID"`} />
                  <p className="text-xs text-muted-foreground mt-2">
                    ⚠️ Copy the Device ID and use it in <code className="text-xs bg-accent px-1 py-0.5 rounded font-mono">config.json</code> below. It must be unique per device.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">4</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Download and Configure the Agent</h3>
                  <CodeBlock code={`# Create agent directory
mkdir -p ~/monitoring-agent && cd ~/monitoring-agent

# Generate device ID
DEVICE_ID="mac-$(ioreg -d2 -c IOPlatformExpertDevice | awk -F'"' '/IOPlatformUUID/{print $4}' | tr '[:upper:]' '[:lower:]' | cut -c1-12)"

# Create config.json
cat > config.json << EOF
{
  "server_url": "${agentIngestUrl}",
  "api_key": "Ahmed@1985",
  "device_id": "$DEVICE_ID",
  "username": "auto",
  "screenshot_interval": 300,
  "heartbeat_interval": 60,
  "batch_size": 10,
  "monitor_files": true,
  "monitor_screenshots": true,
  "screenshot_quality": 60,
  "file_watch_paths": [
    "$HOME/Documents",
    "$HOME/Desktop",
    "$HOME/Downloads"
  ]
}
EOF

echo "Config created with device_id: $DEVICE_ID"`} />
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">5</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Create the Agent Script</h3>
                  <p className="text-sm text-muted-foreground">
                    Save the following as <code className="text-xs bg-accent px-1 py-0.5 rounded font-mono">agent.py</code>:
                  </p>
                  <CodeBlock code={macAgentCode} />
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">6</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Run the Agent</h3>
                  <CodeBlock code={`# Start the agent
python3 agent.py

# Or run in background
nohup python3 agent.py > agent.log 2>&1 &`} />
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">7</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Set Up as LaunchAgent (Auto-start)</h3>
                  <CodeBlock code={`# Create LaunchAgent plist
cat > ~/Library/LaunchAgents/com.monitoring.agent.plist << 'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.monitoring.agent</string>
    <key>ProgramArguments</key>
    <array>
        <string>/usr/bin/python3</string>
        <string>$HOME/monitoring-agent/agent.py</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>$HOME/monitoring-agent/agent.log</string>
</dict>
</plist>
EOF

# Load the agent
launchctl load ~/Library/LaunchAgents/com.monitoring.agent.plist`} />
                </div>
              </div>
            </div>
          </div>

          {/* macOS Permissions */}
          <div className="glass-card rounded-xl p-6 space-y-4">
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <Shield className="h-4 w-4 text-warning" /> Required macOS Permissions
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {[
                { name: "Accessibility", desc: "Required for tracking active applications", path: "System Settings → Privacy & Security → Accessibility" },
                { name: "Screen Recording", desc: "Required for screenshot capture", path: "System Settings → Privacy & Security → Screen Recording" },
                { name: "Full Disk Access", desc: "Required for file monitoring", path: "System Settings → Privacy & Security → Full Disk Access" },
                { name: "Automation", desc: "Required for AppleScript commands", path: "System Settings → Privacy & Security → Automation" },
              ].map((perm) => (
                <div key={perm.name} className="rounded-lg border border-border/50 p-3 space-y-1">
                  <p className="text-sm font-medium text-foreground">{perm.name}</p>
                  <p className="text-xs text-muted-foreground">{perm.desc}</p>
                  <p className="text-[11px] text-primary font-mono">{perm.path}</p>
                </div>
              ))}
            </div>
          </div>
        </TabsContent>

        {/* Windows Agent Installation */}
        <TabsContent value="install-win" className="space-y-6">
          <div className="glass-card rounded-xl p-6 space-y-6">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
                <Monitor className="h-5 w-5 text-primary" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-foreground">Windows Agent Installation</h2>
                <p className="text-xs text-muted-foreground">Install the monitoring agent on Windows 10/11 devices</p>
              </div>
              <Button
                size="sm"
                className="ml-auto gap-2"
                onClick={() => downloadFile("windows-agent.py", winAgentCode, "text/x-python")}
              >
                <Download className="h-4 w-4" /> Download Windows Agent
              </Button>
            </div>

            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">1</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Prerequisites</h3>
                  <ul className="text-sm text-muted-foreground space-y-1">
                    <li className="flex items-center gap-2"><CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" /> Windows 10 (1903+) or Windows 11</li>
                    <li className="flex items-center gap-2"><CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" /> Python 3.9 or later (add to PATH during install)</li>
                    <li className="flex items-center gap-2"><CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" /> Administrator privileges</li>
                    <li className="flex items-center gap-2"><CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" /> Network connectivity to the monitoring server</li>
                    <li className="flex items-center gap-2"><CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" /> Windows Defender / antivirus exclusion for agent directory</li>
                  </ul>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">2</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Install Python Dependencies</h3>
                  <p className="text-xs text-muted-foreground mb-1">Open <strong>PowerShell as Administrator</strong>:</p>
                  <CodeBlock code={`pip install requests psutil pywin32 Pillow watchdog wmi`} />
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">3</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Generate a Fixed Device ID</h3>
                  <p className="text-sm text-muted-foreground">
                    Each device needs a <strong>unique, persistent ID</strong> that stays the same across reboots. Run this in <strong>PowerShell as Administrator</strong>:
                  </p>
                  <CodeBlock code={`# Generate a fixed device ID from motherboard serial (recommended)
$serial = (Get-WmiObject Win32_BaseBoard).SerialNumber
$DEVICE_ID = "win-$($serial.Substring(0, [Math]::Min(12, $serial.Length)))".ToLower()
Write-Host "Your Device ID: $DEVICE_ID"

# Alternative: use BIOS UUID
$uuid = (Get-WmiObject Win32_ComputerSystemProduct).UUID
$DEVICE_ID = "win-$($uuid.Substring(0,12).ToLower())"
Write-Host "Your Device ID: $DEVICE_ID"

# Fallback: hostname + username
$DEVICE_ID = "$($env:COMPUTERNAME)-$($env:USERNAME)".ToLower()
Write-Host "Your Device ID: $DEVICE_ID"`} />
                  <p className="text-xs text-muted-foreground mt-2">
                    ⚠️ Copy the Device ID and use it in <code className="text-xs bg-accent px-1 py-0.5 rounded font-mono">config.json</code> below. It must be unique per device.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">4</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Create Agent Directory &amp; Configuration</h3>
                  <CodeBlock code={`# PowerShell - create agent directory
New-Item -ItemType Directory -Force -Path "C:\\MonitoringAgent"
cd C:\\MonitoringAgent

# Generate device ID
$serial = (Get-WmiObject Win32_BaseBoard).SerialNumber
$DEVICE_ID = "win-$($serial.Substring(0, [Math]::Min(12, $serial.Length)))".ToLower()

# Create config.json
@"
{
  "server_url": "${agentIngestUrl}",
  "api_key": "Ahmed@1985",
  "device_id": "$DEVICE_ID",
  "username": "$($env:USERNAME)",
  "company_id": "${companyIdPlaceholder}",
  "screenshot_interval": 300,
  "heartbeat_interval": 60,
  "batch_size": 10,
  "monitor_files": true,
  "monitor_usb": true,
  "monitor_screenshots": true,
  "file_watch_paths": [
    "C:\\\\Users\\\\$($env:USERNAME)\\\\Documents",
    "C:\\\\Users\\\\$($env:USERNAME)\\\\Desktop"
  ]
}
"@ | Out-File -Encoding utf8 config.json

Write-Host "Config created with device_id: $DEVICE_ID"`} />
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">5</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Quick Connectivity Test</h3>
                  <p className="text-sm text-muted-foreground">
                    Before installing the full agent, <strong>verify the server URL and API key work</strong> by running this in PowerShell:
                  </p>
                  <CodeBlock code={`# Quick connectivity test — should print "success":true
Invoke-RestMethod -Uri "${agentIngestUrl}" -Method POST -ContentType "application/json" -Headers @{"x-api-key"="Ahmed@1985"} -Body (@{
  device_id   = "$($env:COMPUTERNAME)"
  username    = "$($env:USERNAME)"
  os          = "Windows"
  agent_version = "1.0.0"
  ip_address  = "0.0.0.0"
  events      = @()
} | ConvertTo-Json)`} />
                  <p className="text-xs text-muted-foreground mt-2">
                    ✅ If you see <code className="text-xs bg-accent px-1 py-0.5 rounded font-mono">{`{ success: true }`}</code>, the connection is working. Proceed to the next step.<br/>
                    ❌ If you get a <code className="text-xs bg-accent px-1 py-0.5 rounded font-mono">401 Unauthorized</code> error, check the API key. If you get a timeout, check your network/firewall.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">6</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Create the Windows Agent Script</h3>
                  <p className="text-sm text-muted-foreground">
                    Save the following as <code className="text-xs bg-accent px-1 py-0.5 rounded font-mono">agent.py</code> in <code className="text-xs bg-accent px-1 py-0.5 rounded font-mono">C:\MonitoringAgent\</code>:
                  </p>
                  <CodeBlock code={winAgentCode} />
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">7</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Run the Agent</h3>
                  <CodeBlock code={`# Run in PowerShell
cd C:\\MonitoringAgent
python agent.py

# Or run hidden in background (no console window)
pythonw agent.py`} />
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">8</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Install as a Windows Service (Auto-start)</h3>
                  <p className="text-xs text-muted-foreground mb-1">Option A: Using <strong>NSSM</strong> (Non-Sucking Service Manager):</p>
                  <CodeBlock code={`# Download NSSM from https://nssm.cc/download
# Extract nssm.exe to C:\\MonitoringAgent\\

# Install the service (run as Administrator)
nssm install MonitoringAgent "C:\\Python39\\python.exe" "C:\\MonitoringAgent\\agent.py"
nssm set MonitoringAgent AppDirectory "C:\\MonitoringAgent"
nssm set MonitoringAgent DisplayName "Monitoring Agent"
nssm set MonitoringAgent Description "Employee Monitoring Agent Service"
nssm set MonitoringAgent Start SERVICE_AUTO_START
nssm set MonitoringAgent AppStdout "C:\\MonitoringAgent\\agent.log"
nssm set MonitoringAgent AppStderr "C:\\MonitoringAgent\\error.log"

# Start the service
nssm start MonitoringAgent`} />
                  <p className="text-xs text-muted-foreground mt-3 mb-1">Option B: Using <strong>Task Scheduler</strong> (no extra tools):</p>
                  <CodeBlock code={`# PowerShell (run as Administrator)
$action = New-ScheduledTaskAction \`
  -Execute "pythonw.exe" \`
  -Argument "C:\\MonitoringAgent\\agent.py" \`
  -WorkingDirectory "C:\\MonitoringAgent"

$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet \`
  -AllowStartIfOnBatteries \`
  -DontStopIfGoingOnBatteries \`
  -RestartCount 3 \`
  -RestartInterval (New-TimeSpan -Minutes 1)

$principal = New-ScheduledTaskPrincipal \`
  -UserId "$env:USERNAME" \`
  -RunLevel Highest

Register-ScheduledTask \`
  -TaskName "MonitoringAgent" \`
  -Action $action \`
  -Trigger $trigger \`
  -Settings $settings \`
  -Principal $principal \`
  -Description "Employee Monitoring Agent"`} />
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">8</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Manage the Service</h3>
                  <CodeBlock code={`# Check status
nssm status MonitoringAgent

# Stop the service
nssm stop MonitoringAgent

# Restart the service
nssm restart MonitoringAgent

# Remove the service
nssm remove MonitoringAgent confirm

# --- Or with Task Scheduler ---
# Check running
Get-ScheduledTask -TaskName "MonitoringAgent" | Select State

# Stop
Stop-ScheduledTask -TaskName "MonitoringAgent"

# Remove
Unregister-ScheduledTask -TaskName "MonitoringAgent" -Confirm:$false`} />
                </div>
              </div>
            </div>
          </div>

          {/* Windows-specific notes */}
          <div className="glass-card rounded-xl p-6 space-y-4">
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <Shield className="h-4 w-4 text-warning" /> Windows Configuration Notes
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {[
                { name: "Antivirus Exclusion", desc: "Add C:\\MonitoringAgent to your antivirus exclusions to prevent false positives", path: "Windows Security → Virus & threat protection → Exclusions" },
                { name: "Firewall Rules", desc: "Allow outbound HTTPS connections for the agent process", path: "Windows Firewall → Allow an app → python.exe" },
                { name: "User Account Control", desc: "The agent may need to run as Administrator for full system visibility", path: "Run PowerShell as Administrator for install" },
                { name: "Power Settings", desc: "Prevent sleep during monitoring to ensure continuous data collection", path: "Settings → System → Power → Never sleep when plugged in" },
              ].map((perm) => (
                <div key={perm.name} className="rounded-lg border border-border/50 p-3 space-y-1">
                  <p className="text-sm font-medium text-foreground">{perm.name}</p>
                  <p className="text-xs text-muted-foreground">{perm.desc}</p>
                  <p className="text-[11px] text-primary font-mono">{perm.path}</p>
                </div>
              ))}
            </div>
          </div>
        </TabsContent>

        {/* API Reference */}
        <TabsContent value="api" className="space-y-6">
          <div className="glass-card rounded-xl p-6 space-y-6">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-success/10">
                <Server className="h-5 w-5 text-success" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-foreground">Agent Ingest API</h2>
                <p className="text-xs text-muted-foreground">
                  <Badge variant="outline" className="text-[10px] mr-2 bg-success/10 text-success border-success/20">POST</Badge>
                  {agentIngestUrl}
                </p>
              </div>
            </div>

            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-foreground mb-2">Headers</h3>
                <CodeBlock code={`x-api-key: YOUR_AGENT_API_KEY
Content-Type: application/json`} />
              </div>

              <div>
                <h3 className="text-sm font-semibold text-foreground mb-2">Request Body</h3>
                <CodeBlock code={`{
  "device_id": "MBP-001",
  "username": "sarah.chen",
  "company_id": "uuid-optional",
  "os": "macOS 14.2",
  "agent_version": "2.4.1",
  "ip_address": "192.168.1.12",
  "events": [
    {
      "type": "app_usage",
      "ts": 1711500000,
      "data": {
        "app_name": "VS Code",
        "message": "Switched to VS Code"
      }
    },
    {
      "type": "file",
      "ts": 1711500060,
      "data": {
        "action": "modified",
        "path": "/src/app.ts",
        "message": "Modified /src/app.ts"
      }
    },
    {
      "type": "usb",
      "ts": 1711500120,
      "data": {
        "action": "connected",
        "device": "SanDisk USB 64GB",
        "message": "USB connected: SanDisk USB 64GB"
      }
    },
    {
      "type": "heartbeat",
      "ts": 1711500180,
      "data": {
        "status": "active",
        "message": "Heartbeat - active"
      }
    }
  ],
  "screenshots": [
    {
      "image_url": "https://storage.example.com/ss-001.png",
      "ts": 1711500300
    }
  ]
}`} />
              </div>

              <div>
                <h3 className="text-sm font-semibold text-foreground mb-2">Response (200 OK)</h3>
                <CodeBlock code={`{
  "success": true,
  "events_count": 4,
  "alerts_count": 1
}`} />
              </div>

              <div>
                <h3 className="text-sm font-semibold text-foreground mb-2">Event Types</h3>
                <div className="glass-card rounded-lg overflow-hidden">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border/50">
                        <th className="px-4 py-2 text-left text-xs font-semibold text-muted-foreground">Type</th>
                        <th className="px-4 py-2 text-left text-xs font-semibold text-muted-foreground">Description</th>
                        <th className="px-4 py-2 text-left text-xs font-semibold text-muted-foreground">Data Fields</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/30">
                      {[
                        { type: "app_usage", desc: "Application focus change", fields: "app_name, message" },
                        { type: "file", desc: "File create/modify/delete", fields: "action, path, message" },
                        { type: "usb", desc: "USB device connect/remove", fields: "action, device, message" },
                        { type: "screenshot", desc: "Screen capture event", fields: "url, message" },
                        { type: "heartbeat", desc: "Agent alive signal", fields: "status, message" },
                        { type: "web_activity", desc: "Browser URL/tab change", fields: "url, domain, title, message" },
                      ].map((e) => (
                        <tr key={e.type} className="hover:bg-accent/50">
                          <td className="px-4 py-2 font-mono text-xs text-primary">{e.type}</td>
                          <td className="px-4 py-2 text-foreground">{e.desc}</td>
                          <td className="px-4 py-2 font-mono text-xs text-muted-foreground">{e.fields}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <h3 className="text-sm font-semibold text-foreground mb-2">cURL Example</h3>
                <CodeBlock code={`curl -X POST "${agentIngestUrl}" \\
  -H "x-api-key: YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "device_id": "MBP-001",
    "username": "sarah.chen",
    "events": [{
      "type": "heartbeat",
      "ts": '$(date +%s)',
      "data": {"status": "active"}
    }]
  }'`} />
              </div>

              <div>
                <h3 className="text-sm font-semibold text-foreground mb-2">PowerShell Example (Windows)</h3>
                <CodeBlock code={`$body = @{
    device_id = "$env:COMPUTERNAME"
    username  = "$env:USERNAME"
    events    = @(
        @{
            type = "heartbeat"
            ts   = [int][double]::Parse(
                (Get-Date -UFormat %s))
            data = @{ status = "active" }
        }
    )
} | ConvertTo-Json -Depth 5

Invoke-RestMethod \`
  -Uri "${agentIngestUrl}" \`
  -Method POST \`
  -Headers @{ "x-api-key" = "YOUR_API_KEY" } \`
  -ContentType "application/json" \`
  -Body $body`} />
              </div>
            </div>
          </div>
        </TabsContent>

        {/* Configuration */}
        <TabsContent value="config" className="space-y-6">
          <div className="glass-card rounded-xl p-6 space-y-6">
            <h2 className="text-base font-semibold text-foreground">Agent Configuration Reference</h2>

            <div>
              <h3 className="text-sm font-semibold text-foreground mb-2">Full config.json Reference</h3>
              <CodeBlock code={`{
  // ── Required ──────────────────────────────────────────
  "server_url": "${agentIngestUrl}",
  "api_key": "YOUR_AGENT_API_KEY",
  "device_id": "unique-device-identifier",
  "username": "employee.name",

  // ── Optional ──────────────────────────────────────────
  "company_id": "uuid-if-multi-tenant",
  "screenshot_interval": 300,    // seconds (default: 5 min)
  "heartbeat_interval": 60,      // seconds (default: 1 min)
  "batch_size": 10,              // events per batch
  "monitor_files": true,         // enable file monitoring
  "monitor_usb": true,           // enable USB monitoring
  "monitor_screenshots": true,   // enable screenshots

  // ── File Monitoring Paths ─────────────────────────────
  // macOS:
  "file_watch_paths": [
    "/Users/*/Documents",
    "/Users/*/Desktop"
  ],
  // Windows:
  "file_watch_paths": [
    "C:\\\\Users\\\\%USERNAME%\\\\Documents",
    "C:\\\\Users\\\\%USERNAME%\\\\Desktop"
  ],

  // ── Advanced ──────────────────────────────────────────
  "screenshot_quality": 60,       // JPEG quality (1-100)
  "max_events_buffer": 500,       // max buffered events
  "retry_attempts": 3,            // retries on send failure
  "retry_delay": 10,              // seconds between retries
  "log_level": "info",            // debug | info | warn | error
  "log_file": "agent.log",        // log output file
  "idle_threshold": 300,          // seconds before idle status
  "exclude_apps": [               // apps to ignore
    "LoginWindow", "ScreenSaverEngine",
    "LockApp", "ShellExperienceHost"
  ],
  "exclude_file_patterns": [      // file patterns to ignore
    "*.tmp", "*.log", "~$*",
    "*.swp", "Thumbs.db"
  ]
}`} />
            </div>

            <div>
              <h3 className="text-sm font-semibold text-foreground mb-2">Configuration Parameters</h3>
              <div className="glass-card rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border/50">
                      <th className="px-4 py-2 text-left text-xs font-semibold text-muted-foreground">Parameter</th>
                      <th className="px-4 py-2 text-left text-xs font-semibold text-muted-foreground">Type</th>
                      <th className="px-4 py-2 text-left text-xs font-semibold text-muted-foreground">Default</th>
                      <th className="px-4 py-2 text-left text-xs font-semibold text-muted-foreground">Description</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/30">
                    {[
                      { param: "server_url", type: "string", def: "—", desc: "Ingest endpoint URL (required)" },
                      { param: "api_key", type: "string", def: "—", desc: "Authentication key (required)" },
                      { param: "device_id", type: "string", def: "—", desc: "Unique device identifier (required)" },
                      { param: "username", type: "string", def: "—", desc: "Employee username (required)" },
                      { param: "screenshot_interval", type: "number", def: "300", desc: "Seconds between screenshots" },
                      { param: "heartbeat_interval", type: "number", def: "60", desc: "Seconds between heartbeats" },
                      { param: "batch_size", type: "number", def: "10", desc: "Events per batch upload" },
                      { param: "monitor_files", type: "boolean", def: "true", desc: "Enable file system monitoring" },
                      { param: "monitor_usb", type: "boolean", def: "true", desc: "Enable USB device monitoring" },
                      { param: "monitor_screenshots", type: "boolean", def: "true", desc: "Enable screenshot capture" },
                      { param: "screenshot_quality", type: "number", def: "60", desc: "JPEG quality (1-100)" },
                      { param: "idle_threshold", type: "number", def: "300", desc: "Seconds of inactivity before idle" },
                      { param: "retry_attempts", type: "number", def: "3", desc: "Retries on failed send" },
                      { param: "log_level", type: "string", def: "info", desc: "Logging verbosity" },
                    ].map((r) => (
                      <tr key={r.param} className="hover:bg-accent/50">
                        <td className="px-4 py-2 font-mono text-xs text-primary">{r.param}</td>
                        <td className="px-4 py-2 text-xs text-muted-foreground">{r.type}</td>
                        <td className="px-4 py-2 font-mono text-xs text-foreground">{r.def}</td>
                        <td className="px-4 py-2 text-foreground">{r.desc}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <h3 className="text-sm font-semibold text-foreground mb-2">Environment-Specific Configs</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-lg border border-border/50 p-4 space-y-2">
                  <p className="text-sm font-medium text-foreground flex items-center gap-2"><Apple className="h-4 w-4" /> macOS Recommended</p>
                  <CodeBlock code={`{
  "heartbeat_interval": 60,
  "screenshot_interval": 300,
  "batch_size": 10,
  "file_watch_paths": [
    "$HOME/Documents",
    "$HOME/Desktop",
    "$HOME/Downloads"
  ],
  "exclude_apps": [
    "LoginWindow",
    "ScreenSaverEngine"
  ]
}`} />
                </div>
                <div className="rounded-lg border border-border/50 p-4 space-y-2">
                  <p className="text-sm font-medium text-foreground flex items-center gap-2"><Monitor className="h-4 w-4" /> Windows Recommended</p>
                  <CodeBlock code={`{
  "heartbeat_interval": 60,
  "screenshot_interval": 300,
  "batch_size": 10,
  "file_watch_paths": [
    "C:\\\\Users\\\\%USERNAME%\\\\Documents",
    "C:\\\\Users\\\\%USERNAME%\\\\Desktop",
    "C:\\\\Users\\\\%USERNAME%\\\\Downloads"
  ],
  "exclude_apps": [
    "LockApp",
    "ShellExperienceHost",
    "SearchUI"
  ]
}`} />
                </div>
              </div>
            </div>
          </div>

          <div className="glass-card rounded-xl p-6 space-y-6">
            <h2 className="text-base font-semibold text-foreground">Troubleshooting</h2>
            <div className="space-y-3">
              {[
                { q: "Agent won't start", a: "Check Python version (3.9+), verify config.json exists and is valid JSON, check log output" },
                { q: "Events not appearing in dashboard", a: "Verify API key matches server config, check network connectivity, review agent.log for errors" },
                { q: "Screenshots not capturing (macOS)", a: "Grant Screen Recording permission in System Settings → Privacy & Security" },
                { q: "Screenshots not capturing (Windows)", a: "Run agent as Administrator, or ensure the user session is interactive (not a pure service)" },
                { q: "High CPU usage", a: "Increase heartbeat_interval and screenshot_interval, reduce file_watch_paths scope, add exclude_file_patterns" },
                { q: "Connection refused", a: "Verify server_url is correct and accessible, check firewall rules, test with curl/PowerShell" },
                { q: "USB events not detected (Windows)", a: "Ensure wmi package is installed: pip install wmi" },
                { q: "File events flooding", a: "Add patterns to exclude_file_patterns (e.g. *.tmp, *.log, ~$*)" },
                { q: "Agent killed by antivirus", a: "Add agent directory to antivirus exclusions (Windows Defender: Settings → Exclusions)" },
                { q: "Service won't auto-start", a: "macOS: check launchctl list | grep monitoring. Windows: verify NSSM service status or Task Scheduler" },
              ].map((item) => (
                <div key={item.q} className="rounded-lg border border-border/50 p-3">
                  <p className="text-sm font-medium text-foreground">{item.q}</p>
                  <p className="text-xs text-muted-foreground mt-1">{item.a}</p>
                </div>
              ))}
            </div>
          </div>
        </TabsContent>

        {/* Security */}
        <TabsContent value="security" className="space-y-6">
          <div className="glass-card rounded-xl p-6 space-y-6">
            <h2 className="text-base font-semibold text-foreground">Security Best Practices</h2>

            <div className="space-y-4">
              {[
                {
                  icon: Key,
                  title: "API Key Management",
                  items: [
                    "Store AGENT_API_KEY securely — never commit to version control",
                    "Rotate keys periodically through Settings → API Keys",
                    "Use separate keys for each department or device group",
                  ],
                },
                {
                  icon: Shield,
                  title: "Data Protection",
                  items: [
                    "All data is encrypted in transit via HTTPS/TLS",
                    "Screenshots are stored in private storage buckets",
                    "Row-Level Security (RLS) ensures company data isolation",
                    "Configure data retention policies in Settings",
                  ],
                },
                {
                  icon: Users,
                  title: "Access Control",
                  items: [
                    "Use RBAC roles: Admin, Manager, Viewer",
                    "Admins can manage users, roles, and settings",
                    "Managers can view all data and resolve alerts",
                    "Viewers have read-only dashboard access",
                  ],
                },
                {
                  icon: Cpu,
                  title: "Agent Security",
                  items: [
                    "Agent runs with minimal required privileges",
                    "File monitoring uses read-only access",
                    "USB detection uses system event listeners",
                    "No data is stored locally on the device",
                    "Windows: use NSSM service with a dedicated low-privilege account",
                    "macOS: LaunchAgent runs under the logged-in user context",
                  ],
                },
              ].map((section) => (
                <div key={section.title} className="space-y-2">
                  <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <section.icon className="h-4 w-4 text-primary" />
                    {section.title}
                  </h3>
                  <ul className="space-y-1 pl-6">
                    {section.items.map((item, i) => (
                      <li key={i} className="text-sm text-muted-foreground flex items-start gap-2">
                        <CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0 mt-0.5" />
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </TabsContent>
        {/* Packaging & Installers */}
        <TabsContent value="packaging" className="space-y-6">
          {/* Download Config Files */}
          <div className="glass-card rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
                <Download className="h-5 w-5 text-primary" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-foreground">Download Configuration Files</h2>
                <p className="text-xs text-muted-foreground">Pre-configured config.json files for each platform</p>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="rounded-lg border border-border p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <Monitor className="h-4 w-4 text-primary" />
                  <h3 className="text-sm font-semibold text-foreground">Windows config.json</h3>
                </div>
                <p className="text-xs text-muted-foreground">Includes idle detection, session tracking, USB monitoring, file exclusions, and retry settings.</p>
                <Button size="sm" variant="outline" className="gap-1.5 w-full" onClick={() => downloadJson("windows-config.json", JSON.stringify({
                  server_url: agentIngestUrl,
                  api_key: "YOUR_API_KEY",
                  device_id: "YOUR-WINDOWS-DEVICE-ID",
                  username: "YourWindowsUsername",
                  company_id: "YOUR-COMPANY-UUID",
                  screenshot_interval: 300,
                  heartbeat_interval: 60,
                  batch_size: 10,
                  request_timeout: 30,
                  monitor_files: true,
                  monitor_usb: true,
                  monitor_screenshots: true,
                  file_watch_paths: [
                    "C:\\Users\\YourUsername\\Documents",
                    "C:\\Users\\YourUsername\\Desktop"
                  ],
                  screenshot_quality: 60,
                  max_events_buffer: 500,
                  retry_attempts: 3,
                  retry_delay: 10,
                  log_level: "info",
                  log_file: "agent.log",
                  idle_threshold: 300,
                  idle_check_interval: 15,
                  session_check_interval: 30,
                  exclude_apps: ["LoginWindow", "ScreenSaverEngine", "LockApp", "ShellExperienceHost"],
                  exclude_file_patterns: ["*.tmp", "*.log", "~$*", "*.swp", "Thumbs.db", "*.lnk", "desktop.ini"]
                }, null, 2))}>
                  <Download className="h-3.5 w-3.5" /> Download Windows Config
                </Button>
              </div>
              <div className="rounded-lg border border-border p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <Apple className="h-4 w-4 text-primary" />
                  <h3 className="text-sm font-semibold text-foreground">macOS config.json</h3>
                </div>
                <p className="text-xs text-muted-foreground">Includes idle detection via IOKit, session tracking, browser URL capture, and file exclusions.</p>
                <Button size="sm" variant="outline" className="gap-1.5 w-full" onClick={() => downloadJson("macos-config.json", JSON.stringify({
                  server_url: agentIngestUrl,
                  api_key: "YOUR_API_KEY",
                  device_id: "YOUR-MAC-DEVICE-ID",
                  username: "YourMacUsername",
                  company_id: "YOUR-COMPANY-UUID",
                  screenshot_interval: 300,
                  heartbeat_interval: 60,
                  batch_size: 10,
                  request_timeout: 30,
                  monitor_files: true,
                  monitor_usb: true,
                  monitor_screenshots: true,
                  file_watch_paths: ["~/Documents", "~/Desktop"],
                  screenshot_quality: 60,
                  max_events_buffer: 500,
                  retry_attempts: 3,
                  retry_delay: 10,
                  log_level: "info",
                  idle_threshold: 300,
                  idle_check_interval: 15,
                  session_check_interval: 30,
                  exclude_apps: ["loginwindow", "ScreenSaverEngine", "SystemUIServer", "Finder"],
                  exclude_file_patterns: ["*.tmp", "*.log", "~$*", "*.swp", ".DS_Store"]
                }, null, 2))}>
                  <Download className="h-3.5 w-3.5" /> Download macOS Config
                </Button>
              </div>
            </div>
          </div>

          {/* Windows Packaging */}
          <div className="glass-card rounded-xl p-6 space-y-6">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
                <Monitor className="h-5 w-5 text-primary" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-foreground">Windows — Build .exe / .msi</h2>
                <p className="text-xs text-muted-foreground">Package the agent as a standalone Windows executable</p>
              </div>
            </div>

            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">1</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Install PyInstaller</h3>
                  <CodeBlock code={`pip install pyinstaller`} />
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">2</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Build the .exe</h3>
                  <CodeBlock code={`pyinstaller --onefile --name MonitoringAgent \\
  --hidden-import=psutil --hidden-import=PIL \\
  --hidden-import=watchdog --hidden-import=wmi \\
  --hidden-import=win32gui --hidden-import=win32process \\
  Agent.py

# Output: dist/MonitoringAgent.exe`} />
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">3</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Create Distribution Folder</h3>
                  <CodeBlock code={`MonitoringAgent/
├── MonitoringAgent.exe    # from dist/
├── config.json            # download from above
└── install-service.bat    # auto-start script`} />
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">4</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">install-service.bat (Auto-start as Windows Service)</h3>
                  <CodeBlock code={`@echo off
echo Installing MonitoringAgent as a Windows service...
sc create MonitoringAgent binPath="%~dp0MonitoringAgent.exe" start=auto
sc description MonitoringAgent "Employee Monitoring Agent v4.0.0"
sc start MonitoringAgent
echo Done.
pause`} />
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">5</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Build MSI Installer (Optional)</h3>
                  <CodeBlock code={`pip install cx_Freeze

# setup.py
from cx_Freeze import setup, Executable

setup(
    name="MonitoringAgent",
    version="4.0.0",
    executables=[Executable("Agent.py", base=None,
                            target_name="MonitoringAgent.exe")],
    options={"build_exe": {
        "include_files": ["config.json"],
        "packages": ["psutil", "PIL", "watchdog", "wmi",
                      "win32gui", "win32process"],
    }}
)

# Build MSI
python setup.py bdist_msi`} />
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">6</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Uninstall Script (uninstall-service.bat)</h3>
                  <CodeBlock code={`@echo off
echo Stopping and removing MonitoringAgent service...
sc stop MonitoringAgent
sc delete MonitoringAgent
echo Done.
pause`} />
                </div>
              </div>
            </div>
          </div>

          {/* macOS Packaging */}
          <div className="glass-card rounded-xl p-6 space-y-6">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
                <Apple className="h-5 w-5 text-primary" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-foreground">macOS — Build .app / .pkg</h2>
                <p className="text-xs text-muted-foreground">Package the agent as a macOS application or installer</p>
              </div>
            </div>

            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">1</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Install PyInstaller</h3>
                  <CodeBlock code={`pip3 install pyinstaller`} />
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">2</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Build the .app Bundle</h3>
                  <CodeBlock code={`pyinstaller --onefile --name MonitoringAgent \\
  --osx-bundle-identifier com.monisys.agent \\
  --hidden-import=psutil --hidden-import=PIL \\
  --hidden-import=watchdog \\
  macos-agent.py

# Output: dist/MonitoringAgent`} />
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">3</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Create LaunchDaemon plist</h3>
                  <p className="text-xs text-muted-foreground">Save as <code className="text-xs bg-accent px-1 py-0.5 rounded font-mono">com.monisys.agent.plist</code>:</p>
                  <CodeBlock code={`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.monisys.agent</string>
    <key>ProgramArguments</key>
    <array>
        <string>/usr/local/bin/MonitoringAgent</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>WorkingDirectory</key>
    <string>/usr/local/share/monisys</string>
</dict>
</plist>`} />
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">4</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Build .pkg Installer</h3>
                  <CodeBlock code={`# Create install layout
mkdir -p pkg-root/usr/local/bin
mkdir -p pkg-root/usr/local/share/monisys
mkdir -p pkg-root/Library/LaunchDaemons

# Copy files
cp dist/MonitoringAgent pkg-root/usr/local/bin/
cp config.json pkg-root/usr/local/share/monisys/
cp com.monisys.agent.plist pkg-root/Library/LaunchDaemons/

# Build .pkg (must run on macOS)
pkgbuild --root pkg-root \\
  --identifier com.monisys.agent \\
  --version 4.0.0 \\
  MonitoringAgent-4.0.0.pkg`} />
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Badge className="mt-0.5 shrink-0 bg-primary text-primary-foreground">5</Badge>
                <div className="space-y-2 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">Uninstall Script (uninstall.sh)</h3>
                  <CodeBlock code={`#!/bin/bash
echo "Stopping MonitoringAgent..."
sudo launchctl unload /Library/LaunchDaemons/com.monisys.agent.plist
sudo rm /Library/LaunchDaemons/com.monisys.agent.plist
sudo rm /usr/local/bin/MonitoringAgent
sudo rm -rf /usr/local/share/monisys
echo "MonitoringAgent uninstalled."`} />
                </div>
              </div>
            </div>
          </div>

          {/* Quick Reference */}
          <div className="glass-card rounded-xl p-6 space-y-4">
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <HardDrive className="h-4 w-4 text-primary" /> Quick Reference
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border">
                    <th className="text-left p-2 text-xs font-semibold text-muted-foreground">Platform</th>
                    <th className="text-left p-2 text-xs font-semibold text-muted-foreground">Tool</th>
                    <th className="text-left p-2 text-xs font-semibold text-muted-foreground">Output</th>
                    <th className="text-left p-2 text-xs font-semibold text-muted-foreground">Auto-start</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-border/50">
                    <td className="p-2 text-foreground">Windows</td>
                    <td className="p-2 text-muted-foreground font-mono text-xs">PyInstaller + cx_Freeze</td>
                    <td className="p-2 text-muted-foreground">.exe / .msi</td>
                    <td className="p-2 text-muted-foreground">Windows Service (sc create)</td>
                  </tr>
                  <tr>
                    <td className="p-2 text-foreground">macOS</td>
                    <td className="p-2 text-muted-foreground font-mono text-xs">PyInstaller + pkgbuild</td>
                    <td className="p-2 text-muted-foreground">.app / .pkg</td>
                    <td className="p-2 text-muted-foreground">LaunchDaemon (plist)</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div className="rounded-lg border border-warning/30 bg-warning/5 p-3">
              <p className="text-xs text-muted-foreground">
                <strong className="text-foreground">Note:</strong> PyInstaller bundles the Python runtime, so end users don't need Python installed. 
                The <code className="text-xs bg-accent px-1 py-0.5 rounded font-mono">config.json</code> file must be placed in the same directory as the executable.
                Edit the placeholders (<code className="text-xs bg-accent px-1 py-0.5 rounded font-mono">YOUR_API_KEY</code>, <code className="text-xs bg-accent px-1 py-0.5 rounded font-mono">YOUR-COMPANY-UUID</code>, etc.) before deployment.
              </p>
            </div>
          </div>
        </TabsContent>

        {/* Chrome Extension */}
        <TabsContent value="chrome-ext" className="space-y-6">
          <div className="glass-card rounded-xl p-6 space-y-6">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
                <Upload className="h-5 w-5 text-primary" />
              </div>
              <div>
                <h2 className="text-xl font-semibold">Upload Monitor — Chrome Extension</h2>
                <p className="text-sm text-muted-foreground">Track file uploads across all browser tabs</p>
              </div>
            </div>

            <div className="space-y-4">
              <div>
                <h3 className="text-base font-medium mb-2">What it monitors</h3>
                <ul className="list-disc list-inside space-y-1 text-sm text-muted-foreground">
                  <li>File picker uploads (<code className="bg-accent px-1 py-0.5 rounded font-mono">&lt;input type="file"&gt;</code>)</li>
                  <li>Drag-and-drop file uploads</li>
                  <li>FormData uploads via <code className="bg-accent px-1 py-0.5 rounded font-mono">fetch()</code> and <code className="bg-accent px-1 py-0.5 rounded font-mono">XMLHttpRequest</code></li>
                </ul>
              </div>

              <div>
                <h3 className="text-base font-medium mb-2">Events captured</h3>
                <ul className="list-disc list-inside space-y-1 text-sm text-muted-foreground">
                  <li><strong>File name</strong> — the original file name</li>
                  <li><strong>Destination URL</strong> — where the file was uploaded to</li>
                  <li><strong>File size & type</strong></li>
                  <li><strong>Timestamp</strong></li>
                </ul>
              </div>

              <div>
                <h3 className="text-base font-medium mb-2">Download & Install</h3>
                <Button
                  className="gap-2"
                  onClick={() => {
                    fetch(`/monisys-extension.zip?v=${Date.now()}`)
                      .then((res) => {
                        if (!res.ok) throw new Error(`Download failed: ${res.status}`);
                        return res.blob();
                      })
                      .then((blob) => {
                        const a = document.createElement("a");
                        a.href = URL.createObjectURL(blob);
                        a.download = "monisys-extension.zip";
                        a.click();
                        URL.revokeObjectURL(a.href);
                        toast.success("Extension downloaded");
                      })
                      .catch((err) => toast.error(err.message));
                  }}
                >
                  <Download className="h-4 w-4" /> Download Extension (.zip)
                </Button>
              </div>

              <div>
                <h3 className="text-base font-medium mb-2">Installation Steps</h3>
                <ol className="list-decimal list-inside space-y-2 text-sm text-muted-foreground">
                  <li>Unzip the downloaded file</li>
                  <li>Open <code className="bg-accent px-1 py-0.5 rounded font-mono">chrome://extensions</code> in Chrome (or Edge, Brave, Arc)</li>
                  <li>Enable <strong>Developer mode</strong> (toggle in top-right)</li>
                  <li>Click <strong>Load unpacked</strong> and select the unzipped folder</li>
                  <li>Click the extension icon and configure:
                    <ul className="list-disc list-inside ml-4 mt-1 space-y-1">
                      <li><strong>Ingest URL</strong>: <code className="bg-accent px-1 py-0.5 rounded font-mono">{agentIngestUrl}</code></li>
                      <li><strong>API Key</strong>: Your agent API key</li>
                      <li><strong>Device ID</strong>: Same device ID used by your desktop agent</li>
                      <li><strong>Username</strong>: The monitored user's name</li>
                    </ul>
                  </li>
                </ol>
              </div>

              <div className="bg-accent/30 border border-border rounded-lg p-4 text-sm space-y-2">
                <p className="font-medium">💡 How it works</p>
                <p className="text-muted-foreground">
                  The extension runs a content script on every page that intercepts file input changes,
                  drag-and-drop events, and FormData submissions. Events are queued locally and flushed
                  to your backend every 60 seconds via the same agent-ingest API. Upload events appear
                  in File Activity → <strong>Uploaded</strong> tab with the destination URL shown.
                </p>
              </div>

              <div className="bg-accent/30 border border-border rounded-lg p-4 text-sm space-y-2">
                <p className="font-medium">🔒 Privacy & Security</p>
                <p className="text-muted-foreground">
                  The extension only captures file metadata (name, size, type) and the destination URL.
                  It does <strong>not</strong> read file contents, browsing history, or page content.
                  All data is sent directly to your own backend — no third-party servers involved.
                  Works on all Chromium browsers: Chrome, Edge, Brave, Arc, Opera.
                </p>
              </div>
            </div>
          </div>
        </TabsContent>
        <TabsContent value="config-gen" className="space-y-6">
          <ConfigGenerator agentIngestUrl={agentIngestUrl} />
        </TabsContent>
      </Tabs>
    </AppLayout>
  );
};

// ─── Config Generator Component ───
function ConfigGenerator({ agentIngestUrl }: { agentIngestUrl: string }) {
  const { profile } = useAuth();
  const [deviceId, setDeviceId] = useState("");
  const [companyId, setCompanyId] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [username, setUsername] = useState("auto");
  const [screenshotInterval, setScreenshotInterval] = useState("300");
  const [heartbeatInterval, setHeartbeatInterval] = useState("60");
  const [batchSize, setBatchSize] = useState("10");
  const [monitorFiles, setMonitorFiles] = useState(true);
  const [monitorUsb, setMonitorUsb] = useState(true);
  const [monitorScreenshots, setMonitorScreenshots] = useState(true);
  const [screenshotQuality, setScreenshotQuality] = useState("60");

  // Auto-fill company_id from the logged-in user's profile
  useEffect(() => {
    if (profile?.company_id && !companyId) {
      setCompanyId(profile.company_id);
    }
  }, [profile?.company_id]);

  const buildConfig = () => {
    const config: Record<string, unknown> = {
      server_url: agentIngestUrl,
      api_key: apiKey || "YOUR_API_KEY",
      device_id: deviceId || "YOUR_DEVICE_ID",
      username: username || "auto",
      screenshot_interval: parseInt(screenshotInterval) || 300,
      heartbeat_interval: parseInt(heartbeatInterval) || 60,
      batch_size: parseInt(batchSize) || 10,
      monitor_files: monitorFiles,
      monitor_usb: monitorUsb,
      monitor_screenshots: monitorScreenshots,
      screenshot_quality: parseInt(screenshotQuality) || 60,
    };
    if (companyId.trim()) config.company_id = companyId.trim();
    return JSON.stringify(config, null, 2);
  };

  const configPreview = buildConfig();

  return (
    <div className="glass-card rounded-xl p-6 space-y-6">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
          <Settings2 className="h-5 w-5 text-primary" />
        </div>
        <div>
          <h2 className="text-base font-semibold text-foreground">Config Generator</h2>
          <p className="text-xs text-muted-foreground">Fill in the fields and download a ready-to-use config.json</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Form */}
        <div className="space-y-4">
          <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
            <Key className="h-4 w-4 text-primary" /> Required Fields
          </h3>

          <div className="space-y-2">
            <Label htmlFor="cfg-device-id" className="text-xs">Device ID <span className="text-destructive">*</span></Label>
            <Input id="cfg-device-id" placeholder="e.g. win-abc123def456" value={deviceId} onChange={e => setDeviceId(e.target.value)} className="h-9 text-sm" />
            <p className="text-[11px] text-muted-foreground">Unique identifier for this device. See the agent install guide for how to generate one.</p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="cfg-api-key" className="text-xs">API Key <span className="text-destructive">*</span></Label>
            <Input id="cfg-api-key" placeholder="Your agent API key" value={apiKey} onChange={e => setApiKey(e.target.value)} className="h-9 text-sm" />
          </div>

          <div className="space-y-2">
            <Label htmlFor="cfg-company-id" className="text-xs">Company ID {profile?.company_id ? <span className="text-success">(auto-filled)</span> : <span className="text-muted-foreground">(optional)</span>}</Label>
            <Input id="cfg-company-id" placeholder="UUID — auto-detected if omitted" value={companyId} onChange={e => setCompanyId(e.target.value)} className="h-9 text-sm" />
            <p className="text-[11px] text-muted-foreground">Auto-populated from your account. Leave blank to auto-associate with the first matching company.</p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="cfg-username" className="text-xs">Username</Label>
            <Input id="cfg-username" placeholder="auto" value={username} onChange={e => setUsername(e.target.value)} className="h-9 text-sm" />
            <p className="text-[11px] text-muted-foreground">Set to "auto" to detect the logged-in OS user automatically.</p>
          </div>

          <h3 className="text-sm font-semibold text-foreground flex items-center gap-2 pt-2">
            <Cpu className="h-4 w-4 text-primary" /> Monitoring Options
          </h3>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="cfg-hb" className="text-xs">Heartbeat Interval (s)</Label>
              <Input id="cfg-hb" type="number" min="10" value={heartbeatInterval} onChange={e => setHeartbeatInterval(e.target.value)} className="h-9 text-sm" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="cfg-ss" className="text-xs">Screenshot Interval (s)</Label>
              <Input id="cfg-ss" type="number" min="30" value={screenshotInterval} onChange={e => setScreenshotInterval(e.target.value)} className="h-9 text-sm" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="cfg-batch" className="text-xs">Batch Size</Label>
              <Input id="cfg-batch" type="number" min="1" value={batchSize} onChange={e => setBatchSize(e.target.value)} className="h-9 text-sm" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="cfg-sq" className="text-xs">Screenshot Quality</Label>
              <Input id="cfg-sq" type="number" min="10" max="100" value={screenshotQuality} onChange={e => setScreenshotQuality(e.target.value)} className="h-9 text-sm" />
            </div>
          </div>

          <div className="space-y-3 pt-1">
            <div className="flex items-center justify-between rounded-lg border border-border/50 p-3">
              <div>
                <p className="text-sm font-medium">File Monitoring</p>
                <p className="text-[11px] text-muted-foreground">Track file create, modify, delete, rename events</p>
              </div>
              <Switch checked={monitorFiles} onCheckedChange={setMonitorFiles} />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border/50 p-3">
              <div>
                <p className="text-sm font-medium">USB Monitoring</p>
                <p className="text-[11px] text-muted-foreground">Detect USB device connections and file transfers</p>
              </div>
              <Switch checked={monitorUsb} onCheckedChange={setMonitorUsb} />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border/50 p-3">
              <div>
                <p className="text-sm font-medium">Screenshots</p>
                <p className="text-[11px] text-muted-foreground">Periodic screen captures</p>
              </div>
              <Switch checked={monitorScreenshots} onCheckedChange={setMonitorScreenshots} />
            </div>
          </div>
        </div>

        {/* Preview + Download */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <FileText className="h-4 w-4 text-primary" /> Preview
            </h3>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" className="gap-1.5 text-xs h-8" onClick={() => copyCode(configPreview)}>
                <Copy className="h-3 w-3" /> Copy
              </Button>
              <Button size="sm" className="gap-1.5 text-xs h-8" onClick={() => {
                if (!deviceId.trim()) { toast.error("Device ID is required"); return; }
                if (!apiKey.trim()) { toast.error("API Key is required"); return; }
                downloadFile("config.json", configPreview, "application/json");
              }}>
                <Download className="h-3 w-3" /> Download config.json
              </Button>
            </div>
          </div>
          <pre className="glass-card rounded-lg p-4 overflow-auto text-sm font-mono text-foreground max-h-[520px] border border-border/50">
            <code>{configPreview}</code>
          </pre>
          <div className="rounded-lg border border-border/50 bg-primary/5 p-3 space-y-1">
            <p className="text-xs font-medium text-foreground">📋 Quick Setup</p>
            <ol className="text-[11px] text-muted-foreground space-y-0.5 list-decimal list-inside">
              <li>Fill in your <strong>Device ID</strong> and <strong>API Key</strong> above</li>
              <li>Adjust monitoring options as needed</li>
              <li>Click <strong>Download config.json</strong></li>
              <li>Place the file in the same directory as your agent script</li>
              <li>Start the agent: <code className="bg-accent px-1 py-0.5 rounded font-mono">python3 agent.py</code></li>
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
}

export default DocsPage;

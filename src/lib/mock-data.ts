// Mock data for the monitoring platform

export interface User {
  id: string;
  username: string;
  email: string;
  department: string;
  status: 'online' | 'offline' | 'idle';
  lastSeen: string;
  productivityScore: number;
  activeTime: string;
  deviceId: string;
}

export interface Device {
  id: string;
  deviceId: string;
  userId: string;
  username: string;
  os: string;
  agentVersion: string;
  status: 'online' | 'offline';
  lastSeen: string;
  ipAddress: string;
}

export interface AppUsage {
  name: string;
  duration: number; // minutes
  category: 'productive' | 'unproductive' | 'neutral';
  icon?: string;
}

export interface ActivityEvent {
  id: string;
  type: 'app_usage' | 'file' | 'usb' | 'screenshot' | 'heartbeat';
  username: string;
  deviceId: string;
  timestamp: string;
  data: Record<string, unknown>;
  message: string;
}

export interface Alert {
  id: string;
  type: 'usb' | 'file' | 'idle' | 'blacklist';
  severity: 'low' | 'medium' | 'high' | 'critical';
  message: string;
  username: string;
  deviceId: string;
  timestamp: string;
  resolved: boolean;
}

export const mockUsers: User[] = [
  { id: '1', username: 'sarah.chen', email: 'sarah@company.com', department: 'Engineering', status: 'online', lastSeen: '2 min ago', productivityScore: 92, activeTime: '7h 23m', deviceId: 'MBP-001' },
  { id: '2', username: 'james.wilson', email: 'james@company.com', department: 'Design', status: 'online', lastSeen: '1 min ago', productivityScore: 87, activeTime: '6h 45m', deviceId: 'MBP-002' },
  { id: '3', username: 'maria.garcia', email: 'maria@company.com', department: 'Marketing', status: 'idle', lastSeen: '15 min ago', productivityScore: 74, activeTime: '5h 12m', deviceId: 'MBP-003' },
  { id: '4', username: 'alex.kumar', email: 'alex@company.com', department: 'Engineering', status: 'online', lastSeen: 'Just now', productivityScore: 95, activeTime: '8h 01m', deviceId: 'MBP-004' },
  { id: '5', username: 'emily.johnson', email: 'emily@company.com', department: 'Sales', status: 'offline', lastSeen: '2h ago', productivityScore: 68, activeTime: '4h 30m', deviceId: 'MBP-005' },
  { id: '6', username: 'david.park', email: 'david@company.com', department: 'Engineering', status: 'online', lastSeen: '3 min ago', productivityScore: 89, activeTime: '7h 10m', deviceId: 'MBP-006' },
  { id: '7', username: 'lisa.wang', email: 'lisa@company.com', department: 'HR', status: 'offline', lastSeen: '1d ago', productivityScore: 71, activeTime: '0h 00m', deviceId: 'MBP-007' },
  { id: '8', username: 'tom.harris', email: 'tom@company.com', department: 'Design', status: 'online', lastSeen: '5 min ago', productivityScore: 83, activeTime: '6h 55m', deviceId: 'MBP-008' },
];

export const mockDevices: Device[] = [
  { id: '1', deviceId: 'MBP-001', userId: '1', username: 'sarah.chen', os: 'macOS 14.2', agentVersion: '2.4.1', status: 'online', lastSeen: '2 min ago', ipAddress: '192.168.1.12' },
  { id: '2', deviceId: 'MBP-002', userId: '2', username: 'james.wilson', os: 'macOS 14.1', agentVersion: '2.4.1', status: 'online', lastSeen: '1 min ago', ipAddress: '192.168.1.15' },
  { id: '3', deviceId: 'MBP-003', userId: '3', username: 'maria.garcia', os: 'macOS 13.6', agentVersion: '2.3.8', status: 'online', lastSeen: '15 min ago', ipAddress: '192.168.1.23' },
  { id: '4', deviceId: 'MBP-004', userId: '4', username: 'alex.kumar', os: 'macOS 14.2', agentVersion: '2.4.1', status: 'online', lastSeen: 'Just now', ipAddress: '192.168.1.31' },
  { id: '5', deviceId: 'MBP-005', userId: '5', username: 'emily.johnson', os: 'macOS 14.0', agentVersion: '2.4.0', status: 'offline', lastSeen: '2h ago', ipAddress: '192.168.1.44' },
  { id: '6', deviceId: 'MBP-006', userId: '6', username: 'david.park', os: 'macOS 14.2', agentVersion: '2.4.1', status: 'online', lastSeen: '3 min ago', ipAddress: '192.168.1.52' },
];

export const mockAppUsage: AppUsage[] = [
  { name: 'VS Code', duration: 245, category: 'productive' },
  { name: 'Chrome', duration: 180, category: 'neutral' },
  { name: 'Slack', duration: 95, category: 'productive' },
  { name: 'Figma', duration: 78, category: 'productive' },
  { name: 'Terminal', duration: 62, category: 'productive' },
  { name: 'Spotify', duration: 45, category: 'unproductive' },
  { name: 'Notion', duration: 38, category: 'productive' },
  { name: 'YouTube', duration: 25, category: 'unproductive' },
  { name: 'Zoom', duration: 20, category: 'productive' },
  { name: 'Twitter', duration: 12, category: 'unproductive' },
];

export const mockEvents: ActivityEvent[] = [
  { id: '1', type: 'app_usage', username: 'sarah.chen', deviceId: 'MBP-001', timestamp: '10:32 AM', data: { app: 'VS Code' }, message: 'Switched to VS Code' },
  { id: '2', type: 'file', username: 'alex.kumar', deviceId: 'MBP-004', timestamp: '10:30 AM', data: { action: 'modified', path: '/src/api/handler.ts' }, message: 'Modified /src/api/handler.ts' },
  { id: '3', type: 'usb', username: 'maria.garcia', deviceId: 'MBP-003', timestamp: '10:28 AM', data: { action: 'connected', device: 'SanDisk USB 64GB' }, message: 'USB device connected: SanDisk USB 64GB' },
  { id: '4', type: 'screenshot', username: 'james.wilson', deviceId: 'MBP-002', timestamp: '10:25 AM', data: { url: '/screenshots/jw-1025.png' }, message: 'Screenshot captured' },
  { id: '5', type: 'app_usage', username: 'david.park', deviceId: 'MBP-006', timestamp: '10:23 AM', data: { app: 'Figma' }, message: 'Switched to Figma' },
  { id: '6', type: 'heartbeat', username: 'tom.harris', deviceId: 'MBP-008', timestamp: '10:20 AM', data: { status: 'active' }, message: 'Heartbeat received - active' },
  { id: '7', type: 'file', username: 'sarah.chen', deviceId: 'MBP-001', timestamp: '10:18 AM', data: { action: 'created', path: '/docs/readme.md' }, message: 'Created /docs/readme.md' },
  { id: '8', type: 'app_usage', username: 'maria.garcia', deviceId: 'MBP-003', timestamp: '10:15 AM', data: { app: 'YouTube' }, message: 'Switched to YouTube' },
];

export const mockAlerts: Alert[] = [
  { id: '1', type: 'usb', severity: 'high', message: 'Unauthorized USB device connected', username: 'maria.garcia', deviceId: 'MBP-003', timestamp: '10:28 AM', resolved: false },
  { id: '2', type: 'blacklist', severity: 'medium', message: 'Blacklisted app detected: BitTorrent', username: 'emily.johnson', deviceId: 'MBP-005', timestamp: '09:45 AM', resolved: false },
  { id: '3', type: 'idle', severity: 'low', message: 'Extended idle period: 45 minutes', username: 'lisa.wang', deviceId: 'MBP-007', timestamp: '09:30 AM', resolved: true },
  { id: '4', type: 'file', severity: 'critical', message: 'Bulk file deletion detected (23 files)', username: 'alex.kumar', deviceId: 'MBP-004', timestamp: '08:15 AM', resolved: false },
  { id: '5', type: 'usb', severity: 'high', message: 'External storage mounted', username: 'james.wilson', deviceId: 'MBP-002', timestamp: 'Yesterday', resolved: true },
];

export const mockHourlyActivity = Array.from({ length: 24 }, (_, i) => ({
  hour: `${i.toString().padStart(2, '0')}:00`,
  active: i >= 9 && i <= 18 ? Math.floor(Math.random() * 40) + 20 : Math.floor(Math.random() * 10),
  idle: i >= 9 && i <= 18 ? Math.floor(Math.random() * 15) + 5 : Math.floor(Math.random() * 5),
}));

export const mockWeeklyProductivity = [
  { day: 'Mon', score: 82 },
  { day: 'Tue', score: 88 },
  { day: 'Wed', score: 76 },
  { day: 'Thu', score: 91 },
  { day: 'Fri', score: 85 },
  { day: 'Sat', score: 12 },
  { day: 'Sun', score: 5 },
];

export const mockDepartmentStats = [
  { department: 'Engineering', activeUsers: 3, avgProductivity: 92, totalHours: 22.5 },
  { department: 'Design', activeUsers: 2, avgProductivity: 85, totalHours: 13.7 },
  { department: 'Marketing', activeUsers: 1, avgProductivity: 74, totalHours: 5.2 },
  { department: 'Sales', activeUsers: 0, avgProductivity: 68, totalHours: 4.5 },
  { department: 'HR', activeUsers: 0, avgProductivity: 71, totalHours: 0 },
];

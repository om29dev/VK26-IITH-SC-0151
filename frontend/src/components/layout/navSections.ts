import type React from 'react';
import {
  ArrowLeftRight,
  FileText,
  History,
  Home,
  Map,
  Radio,
  Settings,
  TriangleAlert,
  UserCog,
  Wrench
} from 'lucide-react';
import type { ActiveView } from '../../routes';

export interface NavItem {
  id: ActiveView;
  label: string;
  /** A few words for the command palette */
  hint: string;
  icon: React.ComponentType<{ size?: number; strokeWidth?: number }>;
}

export interface NavSection {
  title: string;
  items: NavItem[];
}

/** Every page, grouped by what an operator is doing: watching, responding, looking back, configuring. */
export const NAV_SECTIONS: NavSection[] = [
  {
    title: 'Monitor',
    items: [
      { id: 'dashboard', label: 'Dashboard', hint: 'Overview and live readings', icon: Home },
      { id: 'map', label: 'Live Map', hint: 'Nodes on the map', icon: Map },
      { id: 'fleet', label: 'Fleet Nodes', hint: 'Every node and its health', icon: Radio },
      { id: 'compare', label: 'Node Comparison', hint: 'Two nodes side by side', icon: ArrowLeftRight }
    ]
  },
  {
    title: 'Respond',
    items: [
      { id: 'alerts', label: 'Alerts', hint: 'Logged alerts and hazards', icon: TriangleAlert }
    ]
  },
  {
    title: 'Analyze',
    items: [
      { id: 'history', label: 'Telemetry History', hint: 'Past readings and trends', icon: History },
      { id: 'reports', label: 'Reports', hint: 'Audits and exports', icon: FileText }
    ]
  },
  {
    title: 'Configure',
    items: [
      { id: 'setup', label: 'Site Setup', hint: 'Place nodes and networks', icon: Wrench },
      { id: 'settings', label: 'Settings', hint: 'Thresholds, officers, screens', icon: Settings },
      { id: 'account', label: 'Account', hint: 'Your profile and sign-in', icon: UserCog }
    ]
  }
];

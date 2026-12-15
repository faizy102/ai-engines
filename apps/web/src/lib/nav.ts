import type { LucideIcon } from 'lucide-react';
import {
  Activity,
  AppWindow,
  BarChart3,
  BookOpen,
  Bot,
  BookA,
  Boxes,
  Cpu,
  CreditCard,
  Database,
  FlaskConical,
  Gauge,
  KeyRound,
  LayoutDashboard,
  LayoutTemplate,
  Languages,
  ListChecks,
  MessageSquare,
  MessagesSquare,
  Network,
  Plug,
  Route,
  ScrollText,
  Settings,
  SlidersHorizontal,
  Users,
  Workflow,
  Wrench,
} from 'lucide-react';
import type { Permission } from '@xy/permissions';

export interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  /** Hide unless the active role has this permission. */
  permission?: Permission;
  superAdminOnly?: boolean;
  /** Active only on this exact path, not on sub-paths (section overviews). */
  exact?: boolean;
  /** Planned feature: links to /soon/<key> and shows a "Soon" tag. */
  soon?: boolean;
}

export interface NavSection {
  title: string;
  items: NavItem[];
}

export interface PlannedFeature {
  title: string;
  phase: 2 | 3 | 4;
  description: string;
}

export const PLANNED_FEATURES: Record<string, PlannedFeature> = {
  agents: {
    title: 'AI Agents',
    phase: 2,
    description:
      'Agent Studio: configure specialized agents with their own instructions, model, knowledge and tools, test them in a playground, version drafts and publish them privately, organization-wide or via API.',
  },
  templates: {
    title: 'Agent Templates',
    phase: 2,
    description:
      'A template marketplace (support, ERP, accounting, sales, HR, translation and more) to start agents from. Templates define instructions and expected capabilities and never pretend to have access to systems you have not connected.',
  },
  knowledge: {
    title: 'Knowledge Bases',
    phase: 2,
    description:
      'Upload PDFs, Office files, CSV, Markdown and web pages. Documents are processed in the background, chunked, embedded into pgvector and retrieved with source citations, always scoped to your organization.',
  },
  tools: {
    title: 'Tools & Actions',
    phase: 3,
    description:
      'Register your own HTTP APIs as tools with JSON-schema inputs, authentication, timeouts and approval rules. Write operations require explicit confirmation and every execution is audited.',
  },
  workflows: {
    title: 'Workflows',
    phase: 4,
    description:
      'A visual node-based builder for scheduled and webhook-triggered automations with AI steps, conditions, approvals and execution history.',
  },
  integrations: {
    title: 'Integrations',
    phase: 3,
    description: 'Connectors for xyflow ERP, LingoFlow, CRM and e-commerce systems, built on the tool engine.',
  },
  chatbots: {
    title: 'Website Chatbots',
    phase: 3,
    description:
      'An embeddable website widget with branding, domain restrictions, anonymous-session security, rate limiting and a live customization preview.',
  },
  applications: {
    title: 'Applications',
    phase: 3,
    description:
      'Developer portal: register external applications with their own API permissions, usage limits, webhooks and request logs.',
  },
  'execution-logs': {
    title: 'Execution Logs',
    phase: 3,
    description: 'Step-by-step traces of agent runs and tool executions, with inputs, outputs, approvals and errors.',
  },
  conversations: {
    title: 'Conversations',
    phase: 2,
    description:
      'Organization-level conversation review for agents and published chatbots, with explicit permissions and audit trails for sensitive access.',
  },
  billing: {
    title: 'Billing',
    phase: 4,
    description:
      'Plans, entitlements and usage-based billing on top of the usage ledger. Payment integration comes after usage tracking and entitlements are complete.',
  },
};

export const NAV: NavSection[] = [
  {
    title: 'Workspace',
    items: [
      { label: 'Overview', href: '/', icon: LayoutDashboard },
      { label: 'AI Chat', href: '/chat', icon: MessageSquare, permission: 'chat:use' },
    ],
  },
  {
    title: 'Translate',
    items: [
      { label: 'Overview', href: '/translation', icon: Languages, permission: 'translation:use', exact: true },
      { label: 'Playground', href: '/translation/playground', icon: FlaskConical, permission: 'translation:use' },
      { label: 'Jobs', href: '/translation/jobs', icon: ListChecks, permission: 'translation:use' },
      { label: 'Engines', href: '/translation/engines', icon: Cpu, permission: 'translation:use' },
      { label: 'Language Pairs', href: '/translation/routes', icon: Route, permission: 'translation:use' },
      { label: 'Glossaries', href: '/translation/glossaries', icon: BookA, permission: 'translation:use' },
      { label: 'Translation Memory', href: '/translation/memory', icon: Database, permission: 'translation:use' },
      { label: 'Settings', href: '/translation/settings', icon: SlidersHorizontal, permission: 'translation:use' },
    ],
  },
  {
    title: 'Build',
    items: [
      { label: 'AI Agents', href: '/soon/agents', icon: Bot, soon: true },
      { label: 'Agent Templates', href: '/soon/templates', icon: LayoutTemplate, soon: true },
      { label: 'Knowledge Bases', href: '/soon/knowledge', icon: BookOpen, soon: true },
      { label: 'Tools & Actions', href: '/soon/tools', icon: Wrench, soon: true },
      { label: 'Workflows', href: '/soon/workflows', icon: Workflow, soon: true },
    ],
  },
  {
    title: 'Connect',
    items: [
      { label: 'Integrations', href: '/soon/integrations', icon: Plug, soon: true },
      { label: 'Website Chatbots', href: '/soon/chatbots', icon: MessagesSquare, soon: true },
      { label: 'Applications', href: '/soon/applications', icon: AppWindow, soon: true },
      { label: 'API Keys', href: '/api-keys', icon: KeyRound, permission: 'api_keys:read' },
    ],
  },
  {
    title: 'Observe',
    items: [
      { label: 'Conversations', href: '/soon/conversations', icon: ScrollText, soon: true },
      { label: 'Execution Logs', href: '/soon/execution-logs', icon: Activity, soon: true },
      { label: 'Usage & Analytics', href: '/usage', icon: BarChart3, permission: 'usage:read' },
    ],
  },
  {
    title: 'Manage',
    items: [
      { label: 'AI Providers', href: '/providers', icon: Network, permission: 'providers:read' },
      { label: 'AI Models', href: '/models', icon: Boxes, permission: 'models:read' },
      { label: 'Team Members', href: '/team', icon: Users, permission: 'members:read' },
      { label: 'Billing', href: '/soon/billing', icon: CreditCard, soon: true },
      { label: 'Settings', href: '/settings', icon: Settings },
    ],
  },
  {
    title: 'Platform',
    items: [{ label: 'Monitoring', href: '/admin/monitoring', icon: Gauge, superAdminOnly: true }],
  },
];


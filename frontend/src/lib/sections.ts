import { BarChart3, BookOpen, Code2, Inbox, MessageSquare, Search, Settings, Users, type LucideIcon } from 'lucide-react';
import type { Role } from './types';

export interface Section {
  slug: string;
  label: string;
  description: string;
  icon: LucideIcon;
  /** Who sees it. The backend enforces the same rules; this only decides what the menu shows. */
  roles: Role[];
}

const MANAGERS: Role[] = ['super_admin', 'tenant_admin'];

/** The pages of a tenant, in sidebar order. The sidebar and the page header both read from here. */
export const SECTIONS: Section[] = [
  { slug: 'knowledge', label: 'Knowledge base', description: 'The documents the assistant answers from. Upload them, inspect how they were split, and test retrieval.', icon: BookOpen, roles: MANAGERS },
  { slug: 'playground', label: 'Playground', description: 'Chat as a customer and see exactly how each reply was produced.', icon: MessageSquare, roles: MANAGERS },
  { slug: 'conversations', label: 'Conversations', description: 'Every chat, the ones handed to a person, and whether the hand-off email reached the client.', icon: Inbox, roles: ['super_admin', 'tenant_admin', 'agent'] },
  { slug: 'gaps', label: 'Knowledge gaps', description: 'Questions the knowledge base could not answer, most frequent first.', icon: Search, roles: MANAGERS },
  { slug: 'usage', label: 'Usage', description: 'Customer messages, tokens and cost per model, and this month’s budget.', icon: BarChart3, roles: MANAGERS },
  { slug: 'embed', label: 'Embed', description: 'Put the chat widget on the client website and manage its keys.', icon: Code2, roles: MANAGERS },
  { slug: 'team', label: 'Team', description: 'Invite the people who run this workspace: admins who configure it and agents who answer handed-off chats.', icon: Users, roles: MANAGERS },
  { slug: 'settings', label: 'Settings', description: 'How the assistant behaves, who gets hand-off emails, and this tenant data.', icon: Settings, roles: MANAGERS },
];

export const sectionsFor = (role: Role | undefined) => SECTIONS.filter((s) => role && s.roles.includes(role));

import { Bot, CircleHelp, Headset, MessageCircle, MessageSquare, Sparkles, type LucideIcon } from 'lucide-react';
import type { LauncherIcon } from '@/lib/types';

/** Same six icons as the real widget (backend/widget/icons.ts, both from Lucide), so the preview matches. */
export const LAUNCHER_ICONS: { value: LauncherIcon; label: string; Icon: LucideIcon }[] = [
  { value: 'chat', label: 'Chat bubble', Icon: MessageCircle },
  { value: 'message', label: 'Message', Icon: MessageSquare },
  { value: 'headset', label: 'Headset', Icon: Headset },
  { value: 'sparkle', label: 'Sparkle', Icon: Sparkles },
  { value: 'help', label: 'Help', Icon: CircleHelp },
  { value: 'bot', label: 'Bot', Icon: Bot },
];

export const launcherIconFor = (v: string): LucideIcon => LAUNCHER_ICONS.find((i) => i.value === v)?.Icon ?? MessageCircle;

/** Shared between the loader and the panel bundle. */

export interface WidgetConfig {
  title: string;
  subtitle: string;
  greeting: string;
  placeholder: string;
  primaryColor: string;
  position: 'right' | 'left';
  theme: 'light' | 'dark' | 'auto';
  suggestedQuestions: string[];
  showBranding: boolean;
  /** Text next to the launcher icon, e.g. "Ask us anything". Empty = icon only. */
  launcherLabel: string;
  launcherIcon: string;
  /** Uploaded logo shown in the panel header, or null. */
  logoUrl: string | null;
  language: string;
}

export interface PanelContext {
  /** The loader's shadow root: the panel renders inside it so nothing can leak in or out. */
  root: ShadowRoot;
  config: WidgetConfig;
  apiBase: string;
  apiKey: string;
  /** Readable text colour (black or white) for content drawn on the brand colour. */
  onPrimary: string;
  /** Called when the panel closes itself (close button, Escape) so the loader can update the launcher. */
  onClose: () => void;
}

export interface PanelHandle {
  open: () => void;
  close: () => void;
  destroy: () => void;
}

declare global {
  interface Window {
    SupportAssistant?: {
      open: () => void;
      close: () => void;
      toggle: () => void;
      setOffset: (x: number, y: number) => void;
      destroy: () => void;
      /** Set by the panel bundle once it has loaded. */
      _mountPanel?: (ctx: PanelContext) => PanelHandle;
    };
  }
}

import { create } from 'zustand';

/** Interface state that several components share. Server data never goes here: that is TanStack Query's job. */
interface UiState {
  /** The sidebar drawer on narrow screens. */
  drawerOpen: boolean;
  setDrawer: (open: boolean) => void;
  /** The conversation open in the inbox, so it survives switching tabs and filters. */
  selectedConversation: string | null;
  selectConversation: (id: string | null) => void;
}

export const useUiStore = create<UiState>((set) => ({
  drawerOpen: false,
  setDrawer: (drawerOpen) => set({ drawerOpen }),
  selectedConversation: null,
  selectConversation: (selectedConversation) => set({ selectedConversation }),
}));

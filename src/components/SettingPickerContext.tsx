'use client';

import { createContext, type ReactNode } from 'react';
import type { SettingDefinition } from '@/lib/types';

export const SettingPickerContext = createContext<{
  action: (setting: SettingDefinition, expanded: boolean, expand: () => void) => ReactNode;
  detail: (setting: SettingDefinition) => ReactNode;
} | null>(null);

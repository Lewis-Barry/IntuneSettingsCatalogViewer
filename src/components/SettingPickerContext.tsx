'use client';

import { createContext, type ReactNode } from 'react';
import type { SettingDefinition } from '@/lib/types';

/** When provided, top-level SettingRows render this action (e.g. "Add" in the community pack editor). */
export const SettingPickerContext = createContext<((setting: SettingDefinition) => ReactNode) | null>(null);

'use client';

import { createContext, useContext } from 'react';

/** Whether the Zenn import plugin is enabled; set by the dashboard layout. */
export const ZennImportContext = createContext(false);

export const useZennImport = (): boolean => useContext(ZennImportContext);

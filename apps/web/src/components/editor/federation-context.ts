'use client';

import { createContext, useContext } from 'react';

/** Whether this instance federates (a plugin provides ActivityPub); set by the dashboard layout. */
export const FederationContext = createContext(false);

export const useFederation = (): boolean => useContext(FederationContext);

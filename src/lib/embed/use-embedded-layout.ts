'use client';

import { useEffect, useState } from 'react';
import { isFramed, isStylefloEmbed } from '@/lib/env/embed-context';

function readEmbeddedLayout(): boolean {
  if (typeof window === 'undefined') return false;
  return isFramed() || isStylefloEmbed();
}

export function useEmbeddedLayout(): boolean {
  const [embedded, setEmbedded] = useState(readEmbeddedLayout);

  useEffect(() => {
    setEmbedded(readEmbeddedLayout());
  }, []);

  return embedded;
}
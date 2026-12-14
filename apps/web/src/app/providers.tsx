'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from 'next-themes';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useState } from 'react';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { isApiError, setSessionExpiredHandler } from '@/lib/api-client';
import type { ActiveLocale } from '@/lib/i18n/config';
import { I18nProvider } from '@/lib/i18n/context';

function shouldRetry(failureCount: number, error: unknown): boolean {
  // Never retry client errors (4xx) — they will not succeed on their own.
  if (isApiError(error) && error.status >= 400 && error.status < 500) return false;
  return failureCount < 2;
}

export function Providers({
  children,
  initialLocale,
}: {
  children: ReactNode;
  initialLocale: ActiveLocale;
}) {
  const router = useRouter();
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: shouldRetry, refetchOnWindowFocus: false, staleTime: 30_000 },
          mutations: { retry: false },
        },
      }),
  );

  useEffect(() => {
    setSessionExpiredHandler(() => {
      queryClient.clear();
      router.replace('/login');
    });
    return () => {
      setSessionExpiredHandler(null);
    };
  }, [queryClient, router]);

  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="light"
      enableSystem
      enableColorScheme={false}
      storageKey="stratosfera-theme"
      disableTransitionOnChange
    >
      <I18nProvider initialLocale={initialLocale}>
        <QueryClientProvider client={queryClient}>
          <TooltipProvider delayDuration={200}>
            {children}
            <Toaster />
          </TooltipProvider>
        </QueryClientProvider>
      </I18nProvider>
    </ThemeProvider>
  );
}
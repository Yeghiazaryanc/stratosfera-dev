import type { ReactElement } from 'react';

export default function DashboardRouteLoading(): ReactElement {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading page content"
      className="mx-auto w-full max-w-7xl animate-pulse space-y-6 p-4 sm:p-6 lg:p-8"
    >
      <span className="sr-only">Loading...</span>

      {/* Page title & primary action bar */}
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div className="space-y-2.5">
          <div className="h-7 w-56 rounded-lg bg-slate-200/80 dark:bg-slate-800/80" />
          <div className="h-4 w-80 max-w-full rounded-md bg-slate-200/60 dark:bg-slate-800/60" />
        </div>
        <div className="flex items-center gap-2.5">
          <div className="h-9 w-28 rounded-lg bg-slate-200/70 dark:bg-slate-800/70" />
          <div className="h-9 w-36 rounded-lg bg-teal-600/20 dark:bg-teal-500/20" />
        </div>
      </div>

      {/* Summary metric cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div
            key={index}
            className="space-y-3 rounded-xl border border-slate-200/80 bg-white/60 p-4 dark:border-slate-800 dark:bg-slate-900/60"
          >
            <div className="flex items-center justify-between">
              <div className="h-3.5 w-24 rounded bg-slate-200/70 dark:bg-slate-800/70" />
              <div className="h-6 w-6 rounded-md bg-slate-200/60 dark:bg-slate-800/60" />
            </div>
            <div className="h-7 w-20 rounded-md bg-slate-200/90 dark:bg-slate-800/90" />
            <div className="h-3 w-32 rounded bg-slate-200/50 dark:bg-slate-800/50" />
          </div>
        ))}
      </div>

      {/* Main split workspace (covers inbox, bookings, tables & settings layouts) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-3 rounded-xl border border-slate-200/80 bg-white/60 p-4 lg:col-span-4 dark:border-slate-800 dark:bg-slate-900/60">
          <div className="h-9 w-full rounded-lg bg-slate-200/70 dark:bg-slate-800/70" />
          {Array.from({ length: 5 }, (_, index) => (
            <div
              key={index}
              className="flex items-center gap-3 rounded-lg border border-slate-100 p-3 dark:border-slate-800/70"
            >
              <div className="h-9 w-9 shrink-0 rounded-full bg-slate-200/80 dark:bg-slate-800/80" />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="h-3.5 w-2/3 rounded bg-slate-200/80 dark:bg-slate-800/80" />
                <div className="h-3 w-4/5 rounded bg-slate-200/50 dark:bg-slate-800/50" />
              </div>
            </div>
          ))}
        </div>

        <div className="flex flex-col justify-between space-y-4 rounded-xl border border-slate-200/80 bg-white/60 p-5 lg:col-span-8 dark:border-slate-800 dark:bg-slate-900/60">
          <div className="space-y-3">
            <div className="h-5 w-44 rounded-md bg-slate-200/80 dark:bg-slate-800/80" />
            <div className="h-px w-full bg-slate-200/70 dark:bg-slate-800/70" />
            {Array.from({ length: 4 }, (_, index) => (
              <div key={index} className="space-y-2 pt-2">
                <div className="h-3.5 w-3/4 rounded bg-slate-200/70 dark:bg-slate-800/70" />
                <div className="h-3.5 w-1/2 rounded bg-slate-200/50 dark:bg-slate-800/50" />
              </div>
            ))}
          </div>
          <div className="h-10 w-full rounded-lg bg-slate-200/60 dark:bg-slate-800/60" />
        </div>
      </div>
    </div>
  );
}

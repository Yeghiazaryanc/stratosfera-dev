import type { Metadata } from 'next';
import { SandboxView } from '@/components/sandbox/sandbox-view';

export const metadata: Metadata = { title: 'Test Chat Sandbox' };

export default function SandboxPage() {
  return <SandboxView />;
}

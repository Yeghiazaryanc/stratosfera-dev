import type { Metadata } from 'next';
import { AiConfigView } from '@/components/ai-config/ai-config-view';

export const metadata: Metadata = { title: 'AI Persona & Hours' };

export default function AiConfigPage() {
  return <AiConfigView />;
}

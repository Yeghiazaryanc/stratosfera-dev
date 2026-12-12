'use client';

import { SIMULATION_SCENARIOS, type SimulationScenario } from '@stratosfera/shared';
import { FlaskConicalIcon, Loader2Icon, SendIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useSimulateMeta } from '@/hooks/use-channels';
import { errorMessage } from '@/lib/api-client';
import type { Dictionary } from '@/lib/i18n/dictionaries';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';

const CUSTOMERS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

function scenarioLabel(t: Dictionary, scenario: SimulationScenario): string {
  switch (scenario) {
    case 'whatsapp_message':
      return t.channels.scenarioMessage;
    case 'whatsapp_burst':
      return t.channels.scenarioBurst;
    case 'instagram_message':
      return t.channels.scenarioInstagram;
    case 'coexistence_echo':
      return t.channels.scenarioEcho;
  }
}

function isScenario(value: string): value is SimulationScenario {
  return SIMULATION_SCENARIOS.some((s) => s === value);
}

export function SimulatorPanel({
  whatsappConnected,
  instagramConnected,
}: {
  whatsappConnected: boolean;
  instagramConnected: boolean;
}) {
  const { t } = useI18n();
  const simulate = useSimulateMeta();
  const [scenario, setScenario] = useState<SimulationScenario>('whatsapp_message');
  const [customer, setCustomer] = useState<number>(1);
  const [text, setText] = useState('');
  const needsInstagram = scenario === 'instagram_message';
  const ready = needsInstagram ? instagramConnected : whatsappConnected;
  const allowsText = scenario !== 'whatsapp_burst';

  const send = () => {
    if (simulate.isPending || !ready) return;
    const trimmed = text.trim();
    simulate.mutate(
      { scenario, customer, ...(allowsText && trimmed !== '' && { text: trimmed }) },
      {
        onSuccess: () => {
          toast.success(t.channels.simulated);
        },
        onError: (err) => {
          toast.error(t.common.somethingWrong, { description: errorMessage(err) });
        },
      },
    );
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FlaskConicalIcon className="size-4" aria-hidden="true" /> {t.channels.simulatorTitle}
        </CardTitle>
        <CardDescription>{t.channels.simulatorDescription}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="sim-scenario" label={t.channels.scenario}>
            <Select
              value={scenario}
              onValueChange={(v) => {
                if (isScenario(v)) setScenario(v);
              }}
            >
              <SelectTrigger id="sim-scenario">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SIMULATION_SCENARIOS.map((s) => (
                  <SelectItem key={s} value={s}>
                    {scenarioLabel(t, s)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormField>
          <FormField id="sim-customer" label={t.channels.customer}>
            <Select
              value={String(customer)}
              onValueChange={(v) => {
                setCustomer(Number(v));
              }}
            >
              <SelectTrigger id="sim-customer">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CUSTOMERS.map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {fmt(t.channels.customerOption, { n })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormField>
        </div>
        {allowsText && (
          <FormField id="sim-text" label={t.channels.text} description={t.channels.textHint}>
            <Input
              id="sim-text"
              aria-describedby="sim-text-description"
              value={text}
              maxLength={1000}
              onChange={(e) => {
                setText(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  send();
                }
              }}
            />
          </FormField>
        )}
        {!ready && <p className="text-sm text-muted-foreground">{t.channels.needsConnection}</p>}
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            onClick={send}
            disabled={simulate.isPending || !ready}
            className="w-full sm:w-auto"
          >
            {simulate.isPending ? (
              <Loader2Icon className="animate-spin" aria-hidden="true" />
            ) : (
              <SendIcon aria-hidden="true" />
            )}
            {simulate.isPending ? t.channels.simulating : t.channels.simulate}
          </Button>
          <Button asChild variant="outline" className="w-full sm:w-auto">
            <Link href="/inbox">{t.channels.openInbox}</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

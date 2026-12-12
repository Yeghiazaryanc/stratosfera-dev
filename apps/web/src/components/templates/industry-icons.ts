import type { IndustryTemplateSlug } from '@stratosfera/shared';
import {
  BedDoubleIcon,
  CarIcon,
  DumbbellIcon,
  type LucideIcon,
  PartyPopperIcon,
  SparklesIcon,
  StethoscopeIcon,
  UtensilsIcon,
} from 'lucide-react';

export const INDUSTRY_ICONS: Readonly<Record<IndustryTemplateSlug, LucideIcon>> = {
  'beauty-salon': SparklesIcon,
  'dental-clinic': StethoscopeIcon,
  'hotel-resort': BedDoubleIcon,
  restaurant: UtensilsIcon,
  'sports-club': DumbbellIcon,
  entertainment: PartyPopperIcon,
  'auto-service-detailing': CarIcon,
};

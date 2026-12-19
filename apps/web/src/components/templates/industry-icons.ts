import type { CategoryKey } from '@stratosfera/shared';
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

/** One icon per template category (Step 1 of the picker, landing page). */
export const CATEGORY_ICONS: Readonly<Record<CategoryKey, LucideIcon>> = {
  medical_dental: StethoscopeIcon,
  beauty_spa: SparklesIcon,
  hospitality: BedDoubleIcon,
  restaurant_cafe: UtensilsIcon,
  sports_fitness: DumbbellIcon,
  entertainment_kids: PartyPopperIcon,
  auto_service: CarIcon,
};

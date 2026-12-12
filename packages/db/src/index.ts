export { prisma, disconnectPrisma, pingDatabase } from './client';
export { withTenantContext, withUserContext, runInDbContext } from './tenant-context';
export type { TransactionFn } from './tenant-context';
export { isExclusionViolation, isUniqueViolation } from './errors';
export { Prisma } from '@prisma/client';
export type {
  AiConfig as AiConfigRow,
  Booking as BookingRow,
  BookingResource as BookingResourceRow,
  BookingMode as DbBookingMode,
  ResourceKind as DbResourceKind,
  Conversation as ConversationRow,
  Message as MessageRow,
  Service as ServiceRow,
  Tenant as TenantRow,
  WaitlistEntry as WaitlistEntryRow,
  WaitlistStatus as DbWaitlistStatus,
  MemberRole as DbMemberRole,
} from '@prisma/client';

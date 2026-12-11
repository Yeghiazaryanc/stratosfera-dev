declare global {
  namespace Express {
    interface Request {
      /** Set by correlationIdMiddleware for every request. */
      correlationId: string;
    }
  }
}

export {};

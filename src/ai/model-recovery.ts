export class SecModelHttpError extends Error {
  readonly status: number;
  readonly providerCode?: string;
  constructor(status: number, message: string, providerCode?: string) {
    super(message);
    this.name = "SecModelHttpError";
    this.status = status;
    this.providerCode = providerCode;
  }
}

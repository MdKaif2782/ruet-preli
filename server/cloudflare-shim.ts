/** Node stand-in for the `cloudflare:workers` base class used by NightSession. */
export class DurableObject {
  ctx: any
  env: any
  constructor(ctx: any, env: any) {
    this.ctx = ctx
    this.env = env
  }
}

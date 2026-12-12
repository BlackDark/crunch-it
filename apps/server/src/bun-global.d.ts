// @types/bun is left out: its `fetch` type rejects the plain fetch stubs the tests pass around.
declare const Bun: {
  JSONC: { parse(text: string): unknown };
  serve(options: {
    fetch: (request: Request) => Response | Promise<Response>;
    port: number;
    hostname?: string;
  }): {
    readonly port: number | undefined;
    stop(closeActiveConnections?: boolean): Promise<void>;
  };
};

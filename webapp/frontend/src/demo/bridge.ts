// Only used by the demo build (npm run build:demo): the API and the live socket are served by an
// in-browser simulation of the plant. In the normal build __DEMO__ is false and this code is dropped.
import { demoServer } from "./server";

export function demoApi(path: string, method: string, body: unknown): Promise<unknown> {
  return demoServer().api(path, method, body);
}

export function demoLive(onMessage: (m: any) => void): void {
  demoServer().connect(onMessage);
}

export function demoStop(): void {
  demoServer().disconnect();
}

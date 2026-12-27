// Runs the double-click version from start to stop.
import { makeApp, type AppBase } from './app.ts'
import { Lifetime } from './lifetime.ts'
import { startServer, type Asset } from './server.ts'

/** Resolves when it has stopped and nothing of it is left. */
export async function runApp(base: AppBase, show: (url: string) => void, asset?: Asset): Promise<void> {
  let stop = () => {}
  const stopped = new Promise<void>((resolve) => (stop = resolve))
  const life = new Lifetime(stop)
  const server = await startServer({ app: makeApp(base, life) }, asset)
  const timer = setInterval(() => life.tick(), 1000)
  show(server.url)
  await stopped
  clearInterval(timer)
  await server.close()
}

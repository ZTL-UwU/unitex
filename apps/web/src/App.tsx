import { Button } from "@unitex/ui/components/button"

/** Placeholder page. U1 and C11 replace it. */
export function App() {
  return (
    <main className="flex min-h-svh flex-col items-start gap-4 p-6">
      <h1 className="text-lg font-medium">unitex</h1>
      <Button disabled>New project</Button>
    </main>
  )
}

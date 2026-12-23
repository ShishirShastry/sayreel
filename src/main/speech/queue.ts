/** Runs one task at a time; the lowest number goes first, then the oldest. */
export class Queue {
  private readonly tasks: { rank: number; run: () => Promise<void> }[] = []
  private busy = false

  get waiting(): number {
    return this.tasks.length
  }

  add<T>(rank: number, work: () => Promise<T>): Promise<T> {
    return new Promise<T>((done, fail) => {
      let at = this.tasks.findIndex((t) => t.rank > rank)
      if (at < 0) at = this.tasks.length
      this.tasks.splice(at, 0, { rank, run: () => work().then(done, fail) })
      void this.next()
    })
  }

  private async next(): Promise<void> {
    if (this.busy) return
    this.busy = true
    for (let task = this.tasks.shift(); task; task = this.tasks.shift()) await task.run()
    this.busy = false
  }
}

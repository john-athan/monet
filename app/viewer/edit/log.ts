// The edit log every editor shares (docs/viewer.md, "Editing"): changes are Ops, undo and redo walk them, and the
// position the file was last saved at says whether it is dirty.

export interface Op {
  /** German, short: what the change was ("Zelle B3", "Tippen"). */
  label: string;
  do(): void;
  undo(): void;
  /** Swallow `next` into this op (typing letter after letter is one op); true when it did. Runs after next.do(). */
  merge?(next: Op): boolean;
}

export class EditLog {
  private ops: Op[] = [];
  private at = 0;
  /** ops.length position that matches the bytes on disk; -1 when no position does (an undone save point was cut off). */
  private saved = 0;
  private subs = new Set<() => void>();
  /** Set by an editor while its first change must not merge into the last (after a click elsewhere, a save). */
  private sealed = true;

  get dirty() { return this.at !== this.saved; }
  get canUndo() { return this.at > 0; }
  get canRedo() { return this.at < this.ops.length; }
  get size() { return this.at; }

  /** Runs the op and records it. */
  push(op: Op): void {
    op.do();
    this.ops.length = this.at;
    if (this.saved > this.at) this.saved = -1;
    const last = this.ops[this.at - 1];
    if (!this.sealed && last?.merge && this.at !== this.saved && last.merge(op)) { this.emit(); return; }
    this.ops.push(op); this.at++;
    this.sealed = false;
    this.emit();
  }
  /** Ends coalescing: the next push starts its own op. */
  seal() { this.sealed = true; }
  undo(): boolean {
    if (!this.canUndo) return false;
    this.ops[--this.at].undo(); this.sealed = true; this.emit(); return true;
  }
  redo(): boolean {
    if (!this.canRedo) return false;
    this.ops[this.at++].do(); this.sealed = true; this.emit(); return true;
  }
  markSaved() { this.saved = this.at; this.sealed = true; this.emit(); }
  /** After a save that rewrote the model from the new bytes: no undo across it. */
  reset() { this.ops = []; this.at = 0; this.saved = 0; this.sealed = true; this.emit(); }
  onChange(f: () => void): () => void { this.subs.add(f); return () => this.subs.delete(f); }
  private emit() { for (const f of [...this.subs]) f(); }
}

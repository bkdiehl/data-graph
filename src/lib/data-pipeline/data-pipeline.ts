import type { ZodTypeAny } from 'zod';
import { z } from 'zod';

type NodeDef = {
  input?: ZodTypeAny;
  output: ZodTypeAny;
  defaultValue?: any;
};

type NodeFactory<Ctx> = (ctx: Ctx) => NodeDef;

type EffectFn<Ctx> = (ctx: Ctx, set: <K extends keyof Ctx>(key: K, value: Ctx[K]) => void) => void;

type GraphEntry =
  | {
      kind: 'node';
      key: string;
      factory: (ctx: any) => NodeDef;
      deps: readonly string[];
    }
  | {
      kind: 'effect';
      run: (ctx: any, set: any) => void;
      deps: readonly string[];
    };

type Merge<A, B> = A & B;

type SubscribeCallback<Ctx> = (data: { ctx: Ctx; updated: Set<keyof Ctx> }) => void;
type WatchCallback<Ctx> = (data: { ctx: Ctx; key: keyof Ctx }) => void;
type Watcher<Ctx> = { deps: readonly string[]; callback: WatchCallback<Ctx> };

export class DataGraph<Ctx extends Record<string, unknown>> {
  private entries: GraphEntry[] = [];
  private nodeDefs = new Map<string, NodeDef>();
  private subscribers: SubscribeCallback<Ctx>[] = [];
  private watchers: Watcher<Ctx>[] = [];
  private _ctx: Ctx = {} as Ctx;
  private _initialized = false;
  private _debug = false;

  /** Get the current context state */
  get ctx(): Ctx {
    return this._ctx;
  }

  /** Subscribe to run completion. Fires once at the end with final ctx and all updated nodes. */
  subscribe(callback: SubscribeCallback<Ctx>): () => void {
    this.subscribers.push(callback);
    return () => {
      const idx = this.subscribers.indexOf(callback);
      if (idx >= 0) this.subscribers.splice(idx, 1);
    };
  }

  /** Watch specific nodes for changes. Fires each time a watched node changes. */
  watch<const Deps extends readonly (keyof Ctx)[]>(
    deps: Deps,
    callback: (data: { ctx: Ctx; key: Deps[number] }) => void
  ): () => void {
    const watcher: Watcher<Ctx> = { deps: deps as readonly string[], callback };
    this.watchers.push(watcher);
    return () => {
      const idx = this.watchers.indexOf(watcher);
      if (idx >= 0) this.watchers.splice(idx, 1);
    };
  }

  private notifyWatchers(ctx: Ctx, key: string) {
    for (const watcher of this.watchers) {
      if (watcher.deps.includes(key)) {
        watcher.callback({ ctx, key: key as keyof Ctx });
      }
    }
  }

  node<const K extends string, Def extends NodeDef>(
    key: K,
    def: Def
  ): DataGraph<Merge<Ctx, { [P in K]: z.output<Def['output']> }>>;

  node<
    const K extends string,
    const Deps extends readonly string[],
    Factory extends NodeFactory<Ctx>
  >(
    key: K,
    factory: Factory,
    deps: Deps
  ): DataGraph<Merge<Ctx, { [P in K]: z.output<ReturnType<Factory>['output']> }>>;

  node(key: string, arg1: any, deps: readonly string[] = []) {
    const factory = typeof arg1 === 'function' ? arg1 : () => arg1;

    this.entries.push({
      kind: 'node',
      key,
      factory,
      deps,
    });

    return this as any;
  }

  effect<const Deps extends readonly string[]>(fn: EffectFn<Ctx>, deps: Deps): this {
    this.entries.push({
      kind: 'effect',
      run: fn,
      deps: deps as readonly string[],
    });

    return this;
  }

  /** Initialize the pipeline with values. Validates against input schemas (or output if no input). */
  init(input: Partial<Ctx> = {}, debug = false): Ctx {
    this._debug = debug;
    this._ctx = {} as Ctx;
    this._initialized = true;
    return this._evaluate(
      input,
      new Set(this.entries.filter((e) => e.kind === 'node').map((e) => e.key))
    );
  }

  /** Set one or more values. Triggers evaluation from earliest matching node forward. */
  set(values: Partial<Ctx>): Ctx {
    if (!this._initialized) {
      throw new Error('Pipeline not initialized. Call init() first.');
    }

    const keys = Object.keys(values) as (keyof Ctx)[];
    const dirty = new Set<string>();

    // Find all nodes that match the keys being set and mark them dirty
    for (const entry of this.entries) {
      if (entry.kind === 'node' && keys.includes(entry.key as keyof Ctx)) {
        dirty.add(entry.key);
      }
    }

    // Apply the new values to ctx before evaluation
    for (const key of keys) {
      (this._ctx as any)[key] = values[key];
    }

    return this._evaluate(this._ctx, dirty);
  }

  /** Reset to default values */
  reset(): Ctx {
    return this.init({}, this._debug);
  }

  /** Clone this graph to create a variant. Copies node/effect definitions but not runtime state. */
  clone(): DataGraph<Ctx> {
    const cloned = new DataGraph<Ctx>();
    // Copy entries (shallow copy each entry to avoid shared references)
    cloned.entries = this.entries.map((e) => ({ ...e }));
    cloned._debug = this._debug;
    return cloned;
  }

  /** @deprecated Use init() instead */
  run(input: unknown, debug = false): Ctx {
    return this.init(input as Partial<Ctx>, debug);
  }

  private _evaluate(input: Partial<Ctx>, dirtyNodes: Set<string>): Ctx {
    const log = this._debug ? console.log.bind(console) : () => {};
    const order = this.toposort();

    log(
      '📋 Evaluation order:',
      order.map((e) => (e.kind === 'node' ? e.key : `effect(${e.deps.join(',')})`))
    );

    const dirty = new Set(dirtyNodes);
    const changed = new Set<string>();
    const allUpdated = new Set<string>();

    const effectSet = (key: string, value: any) => {
      const def = this.nodeDefs.get(key);
      if (!def) throw new Error(`Unknown node "${key}"`);

      const next = def.output.parse(value);
      if (!Object.is(this._ctx[key as keyof Ctx], next)) {
        log(`  ⚡ effect set "${key}": ${this._ctx[key as keyof Ctx]} → ${next}`);
        (this._ctx as any)[key] = next;
        dirty.add(key);
        changed.add(key);
        allUpdated.add(key);
        this.notifyWatchers(this._ctx, key);
      }
    };

    let iterations = 0;

    while (dirty.size > 0) {
      if (++iterations > 50) {
        throw new Error('Effect loop detected');
      }

      log(`\n🔄 Iteration ${iterations} | dirty: [${[...dirty].join(', ')}]`);
      changed.clear();

      for (const entry of order) {
        if (entry.kind === 'node') {
          if (!dirty.has(entry.key)) continue;

          log(`  📦 node "${entry.key}" evaluating...`);
          const def = entry.factory(this._ctx);
          this.nodeDefs.set(entry.key, def);

          // Get raw value: use input if provided, otherwise use current ctx value or default
          const inputValue = (input as any)?.[entry.key];
          const raw = inputValue !== undefined ? inputValue : def.defaultValue;

          // Parse through input schema (or output if no input schema)
          const schema = def.input ?? def.output;
          let parsed: any;
          try {
            parsed = schema.parse(raw);
          } catch {
            // If parsing fails, use default value
            parsed = def.output.parse(def.defaultValue);
          }

          // Validate against output schema
          const next = def.output.parse(parsed);

          if (!Object.is(this._ctx[entry.key as keyof Ctx], next)) {
            log(`     "${entry.key}": ${this._ctx[entry.key as keyof Ctx]} → ${next}`);
            (this._ctx as any)[entry.key] = next;
            changed.add(entry.key);
            allUpdated.add(entry.key);
            this.notifyWatchers(this._ctx, entry.key);
          } else {
            log(`     "${entry.key}": ${next} (unchanged)`);
          }

          dirty.delete(entry.key);
        } else {
          if (entry.deps.some((d) => changed.has(d))) {
            log(`  🎯 effect(${entry.deps.join(',')}) triggered`);
            entry.run(this._ctx, effectSet);
          }
        }
      }
    }

    log('\n✅ Final ctx:', this._ctx);
    log('📢 Updated nodes:', [...allUpdated]);

    // Notify subscribers (run complete)
    for (const callback of this.subscribers) {
      callback({ ctx: this._ctx, updated: allUpdated as Set<keyof Ctx> });
    }

    return this._ctx;
  }

  private toposort(): GraphEntry[] {
    const visited = new Set<GraphEntry>();
    const visiting = new Set<GraphEntry>();
    const result: GraphEntry[] = [];

    // Build a map of node key to its definition index for detecting forward refs
    const nodeIndex = new Map<string, number>();
    this.entries.forEach((e, i) => {
      if (e.kind === 'node') nodeIndex.set(e.key, i);
    });

    const visit = (entry: GraphEntry, entryIndex: number) => {
      if (visited.has(entry)) return;
      if (visiting.has(entry)) {
        throw new Error('Cycle detected');
      }

      visiting.add(entry);

      for (const dep of entry.deps) {
        const depIdx = nodeIndex.get(dep);
        // Only follow deps to earlier-defined nodes (not forward refs)
        if (depIdx !== undefined && depIdx < entryIndex) {
          const depNode = this.entries[depIdx];
          visit(depNode, depIdx);
        }
      }

      visiting.delete(entry);
      visited.add(entry);
      result.push(entry);
    };

    this.entries.forEach((entry, i) => {
      visit(entry, i);
    });

    return result;
  }
}

const graph = new DataGraph();
graph
  .node(
    'a',
    (ctx) => {
      const { c = 1 } = ctx as { c?: number };
      return {
        input: z.coerce.number().transform((v) => c * 3),
        output: z.number(),
        defaultValue: c * 3,
      };
    },
    ['c']
  )
  .node(
    'b',
    (ctx) => ({
      input: z.coerce.number(),
      output: z.number(),
      defaultValue: ctx.a * 2,
    }),
    ['a']
  )
  .node(
    'c',
    (ctx) => ({
      output: z.number(),
      defaultValue: ctx.b * 2,
    }),
    ['b']
  )
  .effect(
    (ctx, set) => {
      if (ctx.b === 2) {
        set('a', 2);
      }
    },
    ['b']
  )
  .effect(
    (ctx, set) => {
      if (ctx.b === 2) {
        set('b', 3);
      }
    },
    ['c']
  );

// Watch specific nodes for changes
const unwatchA = graph.watch(['a'], ({ ctx, key }) => {
  console.log(`\n👀 Watched: "${String(key)}" changed to:`, ctx[key]);
});

// Subscribe to run completion
const unsubscribe = graph.subscribe(({ ctx, updated }) => {
  console.log('\n✅ Run complete!');
  console.log('   All updated nodes:', [...updated]);
  console.log('   Final state:', ctx);
});

graph.init({ a: 1, b: 2 }, true);

// Update a single value - triggers re-evaluation from that node forward
console.log('\n--- Setting a = 5 ---');
graph.set({ a: 5 });

// Access current state
console.log('\nCurrent ctx:', graph.ctx);

// Reset to defaults
console.log('\n--- Resetting ---');
graph.reset();

// Cleanup
unwatchA();
unsubscribe();

// Test clone functionality
console.log('\n--- Testing clone ---');
const baseGraph = new DataGraph()
  .node('x', { output: z.number(), defaultValue: 1 })
  .node('y', (ctx) => ({ output: z.number(), defaultValue: ctx.x * 2 }), ['x']);

const clonedGraph = baseGraph.clone();

baseGraph.init({ x: 10 });
clonedGraph.init({ x: 5 });

console.log('Base ctx:', baseGraph.ctx);
console.log('Cloned ctx:', clonedGraph.ctx);
console.log(
  'Clone independence:',
  baseGraph.ctx.x === 10 && clonedGraph.ctx.x === 5 ? 'PASS' : 'FAIL'
);

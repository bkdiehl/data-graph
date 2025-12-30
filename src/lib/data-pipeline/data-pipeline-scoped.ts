import type { ZodTypeAny } from 'zod';
import { z } from 'zod';

type NodeDef = {
  input?: ZodTypeAny;
  output: ZodTypeAny;
  defaultValue?: any;
};

type NodeFactory<Ctx, Deps extends readonly (keyof Ctx)[]> = (
  ctx: Pick<Ctx, Deps[number]>
) => NodeDef;

type EffectFn<Ctx, Deps extends readonly (keyof Ctx)[]> = (
  ctx: Pick<Ctx, Deps[number]>,
  set: <K extends keyof Ctx>(key: K, value: Ctx[K]) => void
) => void;

type GraphEntry =
  | {
      kind: 'node';
      key: string;
      factory: (ctx: any) => NodeDef;
      deps: readonly string[];
      scopeId?: string;
    }
  | {
      kind: 'effect';
      run: (ctx: any, set: any) => void;
      deps: readonly string[];
      scopeId?: string;
    }
  | {
      kind: 'scope';
      id: string;
      condition: (ctx: any) => boolean;
      deps: readonly string[];
    };

type Merge<A, B> = A & B;

// Scope builder for defining nodes/effects within a scope
class ScopeBuilder<Ctx extends Record<string, unknown>> {
  constructor(private scopeId: string, private addEntry: (entry: GraphEntry) => void) {}

  node<const K extends string>(key: K, def: NodeDef): ScopeBuilder<Merge<Ctx, { [P in K]: any }>>;

  node<
    const K extends string,
    const Deps extends readonly (keyof Ctx)[],
    Factory extends NodeFactory<Ctx, Deps>
  >(
    key: K,
    factory: Factory,
    deps: Deps
  ): ScopeBuilder<Merge<Ctx, { [P in K]: z.output<ReturnType<Factory>['output']> }>>;

  node(key: string, arg1: any, deps: readonly string[] = []) {
    const factory = typeof arg1 === 'function' ? arg1 : () => arg1;

    this.addEntry({
      kind: 'node',
      key,
      factory,
      deps,
      scopeId: this.scopeId,
    });

    return this as any;
  }

  effect<const Deps extends readonly (keyof Ctx)[]>(fn: EffectFn<Ctx, Deps>, deps: Deps): this {
    this.addEntry({
      kind: 'effect',
      run: fn,
      deps: deps as readonly string[],
      scopeId: this.scopeId,
    });

    return this;
  }
}

export class DataGraph<Ctx extends Record<string, unknown>> {
  private entries: GraphEntry[] = [];
  private nodeDefs = new Map<string, NodeDef>();
  private scopeCounter = 0;

  // Runtime state (persisted between runs)
  private ctx: Record<string, unknown> = {};
  private stored: Record<string, unknown> = {};
  private initialized = new Set<string>();
  private activeScopes = new Set<string>();
  private order: GraphEntry[] | null = null;

  node<const K extends string>(key: K, def: NodeDef): DataGraph<Merge<Ctx, { [P in K]: any }>>;

  node<
    const K extends string,
    const Deps extends readonly (keyof Ctx)[],
    Factory extends NodeFactory<Ctx, Deps>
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

  effect<const Deps extends readonly (keyof Ctx)[]>(fn: EffectFn<Ctx, Deps>, deps: Deps): this {
    this.entries.push({
      kind: 'effect',
      run: fn,
      deps: deps as readonly string[],
    });

    return this;
  }

  scope<const Deps extends readonly (keyof Ctx)[]>(
    condition: (ctx: Pick<Ctx, Deps[number]>) => boolean,
    deps: Deps,
    builder: (scope: ScopeBuilder<Ctx>) => void
  ): this {
    const scopeId = `scope_${this.scopeCounter++}`;

    this.entries.push({
      kind: 'scope',
      id: scopeId,
      condition,
      deps: deps as readonly string[],
    });

    const scopeBuilder = new ScopeBuilder<Ctx>(scopeId, (entry) => this.entries.push(entry));
    builder(scopeBuilder);

    return this;
  }

  run(input: unknown): Partial<Ctx> {
    // Initialize order on first run
    if (!this.order) {
      this.order = this.toposort();
    }

    // Reset state for fresh run
    this.ctx = {};
    this.activeScopes.clear();

    const dirty = new Set<string>();

    // Initially all top-level nodes are dirty
    for (const entry of this.order) {
      if (entry.kind === 'node' && !entry.scopeId) dirty.add(entry.key);
    }

    // Merge input into stored for this run
    if (input && typeof input === 'object') {
      Object.assign(this.stored, input);
    }

    this.evaluate(dirty);

    return { ...this.ctx } as Partial<Ctx>;
  }

  setValue<K extends keyof Ctx>(key: K, value: Ctx[K]): Partial<Ctx> {
    // Initialize order if not done
    if (!this.order) {
      this.order = this.toposort();
    }

    const def = this.nodeDefs.get(key as string);
    if (!def) throw new Error(`Unknown node "${String(key)}"`);

    const next = def.output.parse(value);
    if (Object.is(this.ctx[key as string], next)) {
      return { ...this.ctx } as Partial<Ctx>;
    }

    // Update both ctx and stored
    this.ctx[key as string] = next;
    this.stored[key as string] = next;

    // Mark this node and all dependent nodes as dirty
    const dirty = new Set<string>();
    const keyStr = key as string;

    for (const entry of this.order) {
      if (entry.kind === 'node' && entry.deps.includes(keyStr)) {
        dirty.add(entry.key);
      }
      if (entry.kind === 'scope' && entry.deps.includes(keyStr)) {
        // Scope condition may change, mark all nodes in scope as potentially dirty
        for (const e of this.order) {
          if (e.kind === 'node' && e.scopeId === entry.id) {
            dirty.add(e.key);
          }
        }
      }
    }

    this.evaluate(dirty, new Set([keyStr]));

    return { ...this.ctx } as Partial<Ctx>;
  }

  getValues(): Partial<Ctx> {
    return { ...this.ctx } as Partial<Ctx>;
  }

  private evaluate(dirty: Set<string>, initialChanged?: Set<string>): void {
    const order = this.order!;
    const changed = new Set<string>(initialChanged);

    const set = (key: string, value: any) => {
      const def = this.nodeDefs.get(key);
      if (!def) throw new Error(`Unknown node "${key}"`);

      const next = def.output.parse(value);
      if (!Object.is(this.ctx[key], next)) {
        this.ctx[key] = next;
        this.stored[key] = next;
        dirty.add(key);
        changed.add(key);
      }
    };

    let iterations = 0;
    let isFirstIteration = true;

    while (dirty.size > 0 || isFirstIteration) {
      if (++iterations > 50) {
        throw new Error('Effect loop detected');
      }

      // Don't clear on first iteration to preserve initialChanged
      if (!isFirstIteration) {
        changed.clear();
      }
      isFirstIteration = false;

      for (const entry of order) {
        if (entry.kind === 'scope') {
          const wasActive = this.activeScopes.has(entry.id);
          const isActive = entry.condition(this.ctx);

          if (isActive !== wasActive) {
            if (isActive) {
              this.activeScopes.add(entry.id);
              // Mark all nodes in this scope as dirty
              for (const e of order) {
                if (e.kind === 'node' && e.scopeId === entry.id) {
                  dirty.add(e.key);
                }
              }
            } else {
              this.activeScopes.delete(entry.id);
              // Remove scoped nodes from output (but keep in stored)
              for (const e of order) {
                if (e.kind === 'node' && e.scopeId === entry.id) {
                  delete this.ctx[e.key];
                  dirty.delete(e.key);
                }
              }
            }
          }
          continue;
        }

        // Skip nodes/effects in inactive scopes
        if (entry.scopeId && !this.activeScopes.has(entry.scopeId)) {
          continue;
        }

        if (entry.kind === 'node') {
          if (!dirty.has(entry.key)) continue;

          const def = entry.factory(this.ctx);
          this.nodeDefs.set(entry.key, def);

          // Use current ctx value if present, otherwise fall back to stored or default
          const raw =
            entry.key in this.ctx
              ? this.ctx[entry.key]
              : this.stored[entry.key] ?? def.defaultValue;

          // Try to parse/validate, fall back to default if invalid
          let next: unknown;
          try {
            const parsed = def.input ? def.input.parse(raw) : raw;
            next = def.output.parse(parsed);
          } catch {
            // Value is invalid for current schema, use default
            next = def.output.parse(def.defaultValue);
          }

          if (!Object.is(this.ctx[entry.key], next)) {
            this.ctx[entry.key] = next;
            this.stored[entry.key] = next;
            changed.add(entry.key);
          }

          this.initialized.add(entry.key);
          dirty.delete(entry.key);
        } else if (entry.kind === 'effect') {
          if (entry.deps.some((d) => changed.has(d))) {
            entry.run(this.ctx, set);
          }
        }
      }
    }
  }

  private toposort(): GraphEntry[] {
    const visited = new Set<GraphEntry>();
    const visiting = new Set<GraphEntry>();
    const result: GraphEntry[] = [];

    const findNode = (key: string) => this.entries.find((e) => e.kind === 'node' && e.key === key);

    const findScope = (id: string) => this.entries.find((e) => e.kind === 'scope' && e.id === id);

    const visit = (entry: GraphEntry) => {
      if (visited.has(entry)) return;
      if (visiting.has(entry)) {
        throw new Error('Cycle detected');
      }

      visiting.add(entry);

      // Visit node dependencies
      for (const dep of entry.deps) {
        const depNode = findNode(dep);
        if (depNode) {
          visit(depNode);
        }
        // If dep is not found as a node, it might be defined later in a scope
        // We'll handle this gracefully
      }

      // If this is a scoped entry, ensure scope comes first
      if ('scopeId' in entry && entry.scopeId) {
        const scope = findScope(entry.scopeId);
        if (scope) visit(scope);
      }

      visiting.delete(entry);
      visited.add(entry);
      result.push(entry);
    };

    for (const entry of this.entries) {
      visit(entry);
    }

    return result;
  }
}

// Example: Image/Video generation form with scopes
const graph = new DataGraph()
  .node('type', {
    output: z.enum(['image', 'video']),
    defaultValue: 'image',
  })
  .node(
    'baseModel',
    (ctx) => ({
      output: ctx.type === 'video' ? z.enum(['Veo3', 'Wan']) : z.enum(['SD1', 'SDXL', 'Flux']),
      defaultValue: ctx.type === 'video' ? 'Veo3' : 'SD1',
    }),
    ['type']
  )
  // Image-specific nodes
  .scope(
    (ctx) => ctx.type === 'image',
    ['type'],
    (s) =>
      s
        .node('model', {
          output: z.object({ id: z.number() }),
          defaultValue: { id: 123 },
        })
        .node('loras', {
          output: z.array(z.object({ id: z.number() })),
          defaultValue: [],
        })
        .effect(
          (ctx, set) => {
            // This effect only runs when image scope is active
            console.log('Image effect running, model:', ctx.model);
          },
          ['model']
        )
  )
  // Video-specific nodes
  .scope(
    (ctx) => ctx.type === 'video',
    ['type'],
    (s) =>
      s
        .node('duration', {
          output: z.number(),
          defaultValue: 5,
        })
        .node('fps', {
          output: z.number(),
          defaultValue: 30,
        })
        .effect(
          (ctx, set) => {
            // This effect only runs when video scope is active
            console.log('Video effect running, duration:', ctx.duration);
          },
          ['duration']
        )
  );

console.log('=== Initial run (image) ===');
console.log(graph.run({ type: 'image' }));

console.log('\n=== setValue: type -> video ===');
console.log(graph.setValue('type', 'video'));

console.log('\n=== setValue: duration -> 10 ===');
console.log(graph.setValue('duration', 10));

console.log('\n=== setValue: type -> image (values preserved) ===');
console.log(graph.setValue('type', 'image'));

console.log('\n=== setValue: model -> { id: 999 } ===');
console.log(graph.setValue('model', { id: 999 }));

console.log('\n=== setValue: type -> video (duration should still be 10) ===');
console.log(graph.setValue('type', 'video'));

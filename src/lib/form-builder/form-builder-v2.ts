import { z, type ZodTypeAny } from 'zod';
import { DataGraph } from '../data-pipeline/data-pipeline';
import type {
  BaseInput,
  BaseLayout,
  InputNameOf,
  LayoutNameOf,
  InputPropsOf,
  LayoutPropsOf,
  ControlRef,
  LayoutElement,
  SectionElement,
  SchemaElement,
  Rule,
  SectionDef,
  DeriveProps,
  DeriveHidden,
  ControlSchema,
  SchemaOrFn,
  OnChangeFn,
  DefaultValueFn,
} from './types';

// =============================================================================
// Types
// =============================================================================

type NodeDef = {
  input?: ZodTypeAny;
  output: ZodTypeAny;
  defaultValue?: unknown;
};

/** Control definition for the v2 form builder */
export interface ControlDefV2<TContext = unknown> {
  readonly key: string;
  readonly input: string;
  readonly schema: ControlSchema;
  readonly defaultValue?: unknown | DefaultValueFn<unknown>;
  readonly transient?: boolean;
  readonly excludeFromReset?: boolean;
  readonly props?: Record<string, unknown>;
  readonly deriveProps?: DeriveProps<TContext>;
  readonly hidden?: boolean | DeriveHidden<TContext>;
  readonly onChange?: OnChangeFn<unknown>;
}

/** Stored effect definition */
interface StoredEffect<TContext = unknown> {
  id: string;
  watch: string[];
  run: (
    values: Record<string, unknown>,
    set: (key: string, value: unknown) => void,
    context: TContext
  ) => void;
}

// =============================================================================
// FormBuilderV2 - Integrates DataGraph with form-specific functionality
// =============================================================================

/**
 * FormBuilderV2 extends DataGraph to add form-specific features:
 * - Control definitions with UI metadata (input type, props, deriveProps)
 * - Layout/section schema for rendering
 * - Clone and updateNode for creating form variants
 * - Integration with form store
 */
export class FormBuilderV2<
  TCtx extends Record<string, unknown> = {},
  TInput extends BaseInput = BaseInput,
  TLayout extends BaseLayout = BaseLayout,
  TContext = unknown
> {
  private _graph: DataGraph<TCtx>;
  private _controls: Record<string, ControlDefV2<TContext>> = {};
  private _controlOrder: string[] = [];
  private _sections: Record<string, SectionDef<TLayout, LayoutNameOf<TLayout>>> = {};
  private _schema: SchemaElement[] = [];
  private _effects: StoredEffect<TContext>[] = [];

  constructor(
    graph?: DataGraph<TCtx>,
    controls?: Record<string, ControlDefV2<TContext>>,
    controlOrder?: string[],
    sections?: Record<string, SectionDef<TLayout, LayoutNameOf<TLayout>>>,
    schema?: SchemaElement[],
    effects?: StoredEffect<TContext>[]
  ) {
    this._graph = graph ?? (new DataGraph() as DataGraph<TCtx>);
    this._controls = controls ?? {};
    this._controlOrder = controlOrder ?? [];
    this._sections = sections ?? {};
    this._schema = schema ?? [];
    this._effects = effects ?? [];
  }

  /** Access the underlying DataGraph */
  get graph(): DataGraph<TCtx> {
    return this._graph;
  }

  /** Get current context state from the graph */
  get ctx(): TCtx {
    return this._graph.ctx;
  }

  // ---------------------------------------------------------------------------
  // Control Definition
  // ---------------------------------------------------------------------------

  /**
   * Define a control with a reactive node in the graph.
   * The control's schema is used to create input/output validation in the graph node.
   */
  control<const K extends string, TValue>(
    key: K,
    config: {
      input: InputNameOf<TInput>;
      schema: ControlSchema<TValue, TContext>;
      defaultValue?: TValue | DefaultValueFn<TValue>;
      props?: Record<string, unknown>;
      deriveProps?: DeriveProps<TContext>;
      hidden?: boolean | DeriveHidden<TContext>;
      transient?: boolean;
      excludeFromReset?: boolean;
      onChange?: OnChangeFn<TValue>;
    },
    deps: readonly string[] = []
  ): FormBuilderV2<TCtx & { [P in K]: TValue }, TInput, TLayout, TContext> {
    // Store the control definition
    const newControls = { ...this._controls };
    newControls[key] = {
      key,
      input: config.input,
      schema: config.schema,
      defaultValue: config.defaultValue,
      props: config.props,
      deriveProps: config.deriveProps,
      hidden: config.hidden,
      transient: config.transient,
      excludeFromReset: config.excludeFromReset,
      onChange: config.onChange as OnChangeFn<unknown> | undefined,
    };

    const newControlOrder = [...this._controlOrder];
    if (!newControlOrder.includes(key)) {
      newControlOrder.push(key);
    }

    // Add a node to the graph for this control
    const newGraph = this._graph.node(
      key,
      (ctx) => {
        // Resolve schema based on current props and context
        const resolvedProps = this.resolveProps(key, ctx, config.props, config.deriveProps);
        const schemaObj = this.resolveControlSchema(config.schema, resolvedProps, undefined);

        // Get input/output schemas
        const inputSchema = schemaObj.input
          ? this.resolveSchema(schemaObj.input, resolvedProps, undefined)
          : undefined;
        const outputSchema = this.resolveSchema(schemaObj.output, resolvedProps, undefined);

        // Resolve default value
        let defaultValue: TValue | undefined;
        if (typeof config.defaultValue === 'function') {
          defaultValue = (config.defaultValue as DefaultValueFn<TValue>)(
            ctx as Record<string, unknown>
          );
        } else {
          defaultValue = config.defaultValue;
        }

        return {
          input: inputSchema,
          output: outputSchema,
          defaultValue,
        } as NodeDef;
      },
      deps
    );

    return new FormBuilderV2(
      newGraph as unknown as DataGraph<TCtx & { [P in K]: TValue }>,
      newControls,
      newControlOrder,
      this._sections,
      this._schema,
      this._effects
    );
  }

  // ---------------------------------------------------------------------------
  // Effects
  // ---------------------------------------------------------------------------

  /**
   * Define an effect that watches control values and can set other values.
   */
  effect<const Deps extends readonly (keyof TCtx & string)[]>(
    deps: Deps,
    run: (
      values: { [K in Deps[number]]: TCtx[K] },
      set: <K extends keyof TCtx & string>(key: K, value: TCtx[K]) => void,
      context: TContext
    ) => void
  ): FormBuilderV2<TCtx, TInput, TLayout, TContext> {
    // Store effect for form schema output
    const effectId = `effect_${this._effects.length}`;
    const newEffects = [
      ...this._effects,
      {
        id: effectId,
        watch: deps as unknown as string[],
        run: run as StoredEffect<TContext>['run'],
      },
    ];

    // Add effect to the graph
    const newGraph = this._graph.effect((ctx, set) => {
      const values = {} as { [K in Deps[number]]: TCtx[K] };
      for (const dep of deps) {
        values[dep as Deps[number]] = ctx[dep] as TCtx[Deps[number]];
      }
      run(values, set as any, undefined as TContext);
    }, deps as unknown as string[]);

    return new FormBuilderV2(
      newGraph as unknown as DataGraph<TCtx>,
      this._controls,
      this._controlOrder,
      this._sections,
      this._schema,
      newEffects
    );
  }

  // ---------------------------------------------------------------------------
  // Sections & Layout
  // ---------------------------------------------------------------------------

  /**
   * Define a reusable section with a layout.
   */
  defineSection<TName extends string, TLayoutName extends LayoutNameOf<TLayout>>(
    name: TName,
    config: {
      layout: TLayoutName;
      rule?: Rule;
      defaultElements?: SchemaElement[];
    } & LayoutPropsOf<TLayout, TLayoutName>
  ): FormBuilderV2<TCtx, TInput, TLayout, TContext> {
    const { layout, rule, defaultElements, ...layoutProps } = config;
    const sectionDef: SectionDef<TLayout, TLayoutName> = {
      layout,
      layoutProps: layoutProps as unknown as LayoutPropsOf<TLayout, TLayoutName>,
      ...(defaultElements && { defaultElements }),
      ...(rule && { rule }),
    };

    const newSections = { ...this._sections, [name]: sectionDef };

    return new FormBuilderV2(
      this._graph,
      this._controls,
      this._controlOrder,
      newSections as Record<string, SectionDef<TLayout, LayoutNameOf<TLayout>>>,
      this._schema,
      this._effects
    );
  }

  /**
   * Define the form's element schema (layout structure).
   */
  elements(
    build: (b: {
      control: { [K in keyof TCtx & string]: ControlRef<K> };
      section: Record<
        string,
        (config?: { elements?: SchemaElement[]; rule?: Rule }) => SectionElement
      >;
    }) => SchemaElement[]
  ): FormBuilderV2<TCtx, TInput, TLayout, TContext> {
    // Create control accessor proxy
    const controlAccessor = new Proxy({} as { [K in keyof TCtx & string]: ControlRef<K> }, {
      get: (_target, key: string): ControlRef => ({
        type: 'control',
        key,
      }),
    });

    // Create section accessor proxy
    const sections = this._sections;
    const sectionAccessor = new Proxy(
      {} as Record<
        string,
        (config?: { elements?: SchemaElement[]; rule?: Rule }) => SectionElement
      >,
      {
        get: (_target, sectionName: string) => {
          const sectionDef = sections[sectionName];
          if (!sectionDef) {
            throw new Error(`Section "${sectionName}" is not defined`);
          }
          return (config?: { elements?: SchemaElement[]; rule?: Rule }): SectionElement => {
            const elements = config?.elements ?? sectionDef.defaultElements ?? [];
            const rule = config?.rule ?? sectionDef.rule;
            return {
              type: sectionDef.layout,
              name: sectionName,
              elements,
              ...(rule && { rule }),
              ...sectionDef.layoutProps,
            };
          };
        },
      }
    );

    const rawElements = build({ control: controlAccessor, section: sectionAccessor });

    return new FormBuilderV2(
      this._graph,
      this._controls,
      this._controlOrder,
      this._sections,
      [...this._schema, ...rawElements],
      this._effects
    );
  }

  // ---------------------------------------------------------------------------
  // Clone & Update
  // ---------------------------------------------------------------------------

  /**
   * Clone this form builder to create a variant.
   * Returns a new instance with copied configuration but no runtime state.
   */
  clone(): FormBuilderV2<TCtx, TInput, TLayout, TContext> {
    return new FormBuilderV2(
      this._graph.clone(),
      { ...this._controls },
      [...this._controlOrder],
      { ...this._sections },
      [...this._schema],
      [...this._effects]
    );
  }

  /**
   * Update an existing control's configuration.
   * Returns a new instance with the updated control.
   */
  updateControl<K extends keyof TCtx & string>(
    key: K,
    updates: Partial<Omit<ControlDefV2<TContext>, 'key'>>
  ): FormBuilderV2<TCtx, TInput, TLayout, TContext> {
    const existing = this._controls[key];
    if (!existing) {
      throw new Error(`Control "${key}" is not defined`);
    }

    const newControls = {
      ...this._controls,
      [key]: { ...existing, ...updates },
    };

    return new FormBuilderV2(
      this._graph,
      newControls,
      this._controlOrder,
      this._sections,
      this._schema,
      this._effects
    );
  }

  // ---------------------------------------------------------------------------
  // State Management (delegates to graph)
  // ---------------------------------------------------------------------------

  /** Initialize the form with values */
  init(input: Partial<TCtx> = {}, debug = false): TCtx {
    return this._graph.init(input, debug);
  }

  /** Set one or more values, triggering re-evaluation */
  set(values: Partial<TCtx>): TCtx {
    return this._graph.set(values);
  }

  /** Reset to default values */
  reset(): TCtx {
    return this._graph.reset();
  }

  /** Subscribe to evaluation completion */
  subscribe(callback: (data: { ctx: TCtx; updated: Set<keyof TCtx> }) => void): () => void {
    return this._graph.subscribe(callback);
  }

  /** Watch specific controls for changes */
  watch<const Deps extends readonly (keyof TCtx)[]>(
    deps: Deps,
    callback: (data: { ctx: TCtx; key: Deps[number] }) => void
  ): () => void {
    return this._graph.watch(deps, callback);
  }

  // ---------------------------------------------------------------------------
  // Schema Output (for form store/renderer)
  // ---------------------------------------------------------------------------

  /**
   * Get the form schema for use with form store and renderers.
   * Compatible with existing FormSchema interface.
   */
  getSchema() {
    const controls: Record<
      string,
      {
        schema: ControlSchema;
        defaultValue?: unknown;
        transient?: boolean;
        excludeFromReset?: boolean;
        input: string;
        props?: Record<string, unknown>;
        deriveProps?: DeriveProps<TContext>;
        hidden?: boolean | DeriveHidden<TContext>;
      }
    > = {};

    for (const [key, control] of Object.entries(this._controls)) {
      controls[key] = {
        schema: control.schema,
        input: control.input,
        ...(control.defaultValue !== undefined && { defaultValue: control.defaultValue }),
        ...(control.transient && { transient: control.transient }),
        ...(control.excludeFromReset && { excludeFromReset: control.excludeFromReset }),
        ...(control.props && { props: control.props }),
        ...(control.deriveProps && { deriveProps: control.deriveProps }),
        ...(control.hidden !== undefined && { hidden: control.hidden }),
      };
    }

    // Separate main schema from sections
    const mainSchema: SchemaElement[] = [];
    const sections: Record<string, SchemaElement[]> = {};

    for (const element of this._schema) {
      if ('name' in element && typeof element.name === 'string') {
        sections[element.name] = [element];
      } else {
        mainSchema.push(element);
      }
    }

    // Build effect handlers
    const effectHandlers: Record<string, StoredEffect<TContext>['run']> = {};
    for (const effect of this._effects) {
      effectHandlers[effect.id] = effect.run;
    }

    // Build onChange handlers
    const onChangeHandlers: Record<string, OnChangeFn<unknown>> = {};
    for (const [key, control] of Object.entries(this._controls)) {
      if (control.onChange) {
        onChangeHandlers[key] = control.onChange;
      }
    }

    // Build default value resolvers
    const defaultValueResolvers: Record<string, DefaultValueFn<unknown>> = {};
    for (const [key, control] of Object.entries(this._controls)) {
      if (typeof control.defaultValue === 'function') {
        defaultValueResolvers[key] = control.defaultValue as DefaultValueFn<unknown>;
      }
    }

    return {
      controls,
      controlOrder: this._controlOrder,
      schema: mainSchema,
      sections,
      effects: this._effects.map((e) => ({ id: e.id, watch: e.watch })),
      effectHandlers,
      onChangeHandlers,
      defaultValueResolvers,
      controlGroups: {} as Record<string, string[]>,
      controlGroupOrder: [] as string[],
      storageKeyDerivers: {} as Record<
        string,
        { deps: string[]; compute: (values: Record<string, unknown>) => string }
      >,
      validateInput: this.createValidateInput(),
      validateOutput: this.createValidateOutput(),
    };
  }

  // ---------------------------------------------------------------------------
  // Private Helpers
  // ---------------------------------------------------------------------------

  private resolveProps(
    key: string,
    ctx: TCtx,
    staticProps?: Record<string, unknown>,
    deriveProps?: DeriveProps<TContext>
  ): Record<string, unknown> {
    let props = staticProps ?? {};
    if (deriveProps) {
      const derived = deriveProps.compute(ctx as Record<string, unknown>, undefined as TContext);
      props = { ...props, ...derived };
    }
    return props;
  }

  private resolveControlSchema(
    schema: ControlSchema,
    props: Record<string, unknown>,
    context: unknown
  ): { input?: SchemaOrFn; output: SchemaOrFn } {
    if (typeof schema === 'function') {
      return schema({ props, context });
    }
    return schema;
  }

  private resolveSchema(
    schemaOrFn: SchemaOrFn,
    props: Record<string, unknown>,
    context: unknown
  ): ZodTypeAny {
    if (typeof schemaOrFn === 'function') {
      return schemaOrFn({ props, context });
    }
    return schemaOrFn;
  }

  private createValidateInput(): (
    data: Record<string, unknown>,
    context?: unknown
  ) => Record<string, unknown> {
    return (data, context) => {
      const validated: Record<string, unknown> = {};

      for (const key of this._controlOrder) {
        const value = data[key];
        if (value === undefined) continue;

        const control = this._controls[key];
        if (!control) continue;

        const props = control.props ?? {};
        const schemaObj = this.resolveControlSchema(control.schema, props, context);
        const inputSchema = schemaObj.input
          ? this.resolveSchema(schemaObj.input, props, context)
          : this.resolveSchema(schemaObj.output, props, context);

        const result = inputSchema.safeParse(value);
        if (result.success) {
          validated[key] = result.data;
        }
      }

      return validated;
    };
  }

  private createValidateOutput(): (
    data: Record<string, unknown>,
    context?: unknown
  ) =>
    | { success: true; data: Record<string, unknown> }
    | { success: false; errors: Record<string, string> } {
    return (data, context) => {
      const errors: Record<string, string> = {};
      const validated: Record<string, unknown> = {};

      for (const key of this._controlOrder) {
        const control = this._controls[key];
        if (!control) continue;

        const value = data[key];
        const props = control.props ?? {};
        const schemaObj = this.resolveControlSchema(control.schema, props, context);
        const outputSchema = this.resolveSchema(schemaObj.output, props, context);

        const result = outputSchema.safeParse(value);
        if (result.success) {
          validated[key] = result.data;
        } else {
          errors[key] = result.error.issues[0]?.message ?? 'Invalid value';
        }
      }

      if (Object.keys(errors).length > 0) {
        return { success: false, errors };
      }
      return { success: true, data: validated };
    };
  }
}

// =============================================================================
// Factory Function
// =============================================================================

/**
 * Create a new FormBuilderV2 instance with type parameters for inputs/layouts.
 *
 * @example
 * ```typescript
 * const form = createFormBuilderV2<MyInputs, MyLayouts, MyContext>()
 *   .control('name', {
 *     input: 'text',
 *     schema: { output: z.string() },
 *     defaultValue: '',
 *   })
 *   .control('age', {
 *     input: 'number',
 *     schema: { output: z.number() },
 *     defaultValue: 0,
 *   }, ['name'])
 *   .effect(['name'], (values, set) => {
 *     if (values.name === 'admin') {
 *       set('age', 99);
 *     }
 *   })
 *   .elements(({ control }) => [
 *     control.name,
 *     control.age,
 *   ]);
 *
 * // Initialize and use
 * form.init({ name: 'John' });
 * form.set({ age: 30 });
 *
 * // Subscribe to changes
 * form.subscribe(({ ctx }) => console.log('Updated:', ctx));
 *
 * // Get schema for form renderer
 * const schema = form.getSchema();
 * ```
 */
export function createFormBuilderV2<
  TInput extends BaseInput = BaseInput,
  TLayout extends BaseLayout = BaseLayout,
  TContext = unknown
>(): FormBuilderV2<{}, TInput, TLayout, TContext> {
  return new FormBuilderV2<{}, TInput, TLayout, TContext>();
}

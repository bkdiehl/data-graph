import type { z } from 'zod';
import type {
  BaseInput,
  BaseLayout,
  InputNameOf,
  LayoutNameOf,
  InputPropsOf,
  LayoutPropsOf,
  AnyControlDef,
  InferControlDef,
  ControlRef,
  LayoutElement,
  SectionElement,
  SchemaElement,
  ElementInput,
  Rule,
  SectionDef,
  DefaultValueFn,
  OnChangeFn,
  SerializedEffect,
  StoredEffect,
  ElementBuilder,
  FormOutput,
  ControlDef,
  DeriveProps,
  DeriveHidden,
  ControlSchema,
  SchemaOrFn,
  DerivedStorageKey,
} from './types';

// Helper type to infer value from SchemaOrFn
// - If it's a ZodType<V>, infer V
// - If it's a SchemaFn, fall back to unknown
type InferSchemaValue<T> = T extends z.ZodType<infer V> ? V : unknown;

// Helper to extract the TValue type parameter from a ControlDef
// This avoids union distribution issues with schema.output type
type InferControlValue<T> = T extends ControlDef<any, any, any, infer V, any> ? V : unknown;

// =============================================================================
// Type Utilities for Key Extraction
// =============================================================================

type ExtractKeys<T, Depth extends number[] = []> = Depth['length'] extends 5
  ? never
  : T extends ControlRef<infer K>
  ? K
  : T extends { key: infer K; input: string; schema: { output: z.ZodTypeAny } }
  ? K extends string
    ? K
    : never
  : T extends { elements: readonly (infer E)[] }
  ? ExtractKeys<E, [...Depth, 0]>
  : T extends { elements: (infer E)[] }
  ? ExtractKeys<E, [...Depth, 0]>
  : never;

// Extract inline control definitions from elements array
type ExtractInlineControls<
  T,
  TInput extends BaseInput,
  TContext = unknown,
  Depth extends number[] = []
> = Depth['length'] extends 5
  ? never
  : T extends { key: infer K; input: infer I; schema: { output: infer O } }
  ? K extends string
    ? I extends InputNameOf<TInput>
      ? { [P in K]: ControlDef<K, TInput, I, InferSchemaValue<O>, TContext> }
      : never
    : never
  : T extends { elements: readonly (infer E)[] }
  ? ExtractInlineControls<E, TInput, TContext, [...Depth, 0]>
  : T extends { elements: (infer E)[] }
  ? ExtractInlineControls<E, TInput, TContext, [...Depth, 0]>
  : never;

// Merge extracted inline controls into a single record
type MergeInlineControls<
  T extends readonly unknown[],
  TInput extends BaseInput,
  TContext = unknown
> = T extends readonly [infer First, ...infer Rest]
  ? ExtractInlineControls<First, TInput, TContext> & MergeInlineControls<Rest, TInput, TContext>
  : {};

// =============================================================================
// Effects System Types
// =============================================================================

type Simplify<T> = T extends object ? { [K in keyof T]: T[K] } : T;

// Extract value type directly from ControlDef's TValue type parameter
// This avoids union distribution issues with schema.output type
type ControlValueForKey<TControls, K> = K extends keyof TControls
  ? InferControlValue<TControls[K]>
  : never;

type WatchedValues<TControls, TKeys extends keyof TControls> = {
  [K in TKeys]: InferControlValue<TControls[K]>;
};

type EffectSetter<TControls> = <K extends keyof TControls & string>(
  key: K,
  value: ControlValueForKey<TControls, K>
) => void;

interface EffectDef<
  TControls,
  TContext = unknown,
  TWatchKeys extends keyof TControls = keyof TControls
> {
  watch: TWatchKeys[];
  run: (
    values: WatchedValues<TControls, TWatchKeys>,
    set: EffectSetter<TControls>,
    context: TContext
  ) => void;
}

type EffectBuilderFn<TControls, TContext = unknown> = <
  K extends Extract<keyof Simplify<TControls>, string>
>(
  keys: K[],
  callback: (
    values: WatchedValues<Simplify<TControls>, K>,
    set: EffectSetter<Simplify<TControls>>,
    context: TContext
  ) => void
) => EffectDef<Simplify<TControls>, TContext, K>;

// =============================================================================
// Form Builder Factory
// =============================================================================

export function createFormBuilder<
  TInput extends BaseInput,
  TLayout extends BaseLayout,
  TContext = unknown
>() {
  type LayoutName = LayoutNameOf<TLayout>;

  interface BaseControl {
    readonly key: string;
    readonly input: string;
    readonly schema: ControlSchema;
    readonly defaultValue?: unknown;
    readonly props?: Record<string, unknown>;
    readonly deriveProps?: DeriveProps<TContext>;
    readonly hidden?: boolean | DeriveHidden<TContext>;
  }

  type AnySectionDef = SectionDef<TLayout, LayoutName>;
  type PreprocessorFn = (data: Record<string, unknown>) => Record<string, unknown>;

  class FormBuilder<
    TControls extends Record<string, BaseControl> = {},
    TSections extends Record<string, AnySectionDef> = {},
    TSchemaKeys extends string = never
  > {
    /**
     * Phantom type for inferring form values from the builder.
     * Use `InferFormValues<typeof myForm>` to extract the values type.
     */
    declare readonly $values: {
      [K in keyof TControls]: TControls[K] extends { schema: { output: infer O } }
        ? InferSchemaValue<O>
        : unknown;
    };

    protected _controls: TControls;
    protected _controlOrder: string[];
    protected _sections: TSections;
    protected _schema: SchemaElement[];
    protected _effects: StoredEffect[];
    protected _preprocessors: PreprocessorFn[];
    protected _controlGroups: Record<string, string[]>;
    protected _controlGroupOrder: string[];
    protected _storageKeyDerivers: Record<string, DerivedStorageKey>;

    constructor(
      controls?: TControls,
      controlOrder?: string[],
      sections?: TSections,
      schema?: SchemaElement[],
      effects?: StoredEffect[],
      preprocessors?: PreprocessorFn[],
      controlGroups?: Record<string, string[]>,
      controlGroupOrder?: string[],
      storageKeyDerivers?: Record<string, DerivedStorageKey>
    ) {
      this._controls = (controls ?? {}) as TControls;
      this._controlOrder = controlOrder ?? [];
      this._sections = (sections ?? {}) as TSections;
      this._schema = schema ?? [];
      this._effects = effects ?? [];
      this._preprocessors = preprocessors ?? [];
      this._controlGroups = controlGroups ?? {};
      this._controlGroupOrder = controlGroupOrder ?? [];
      this._storageKeyDerivers = storageKeyDerivers ?? {};
    }

    protected create<
      TC extends Record<string, BaseControl>,
      TS extends Record<string, AnySectionDef>,
      TK extends string
    >(
      controls: TC,
      controlOrder: string[],
      sections: TS,
      schema: SchemaElement[],
      effects?: StoredEffect[],
      preprocessors?: PreprocessorFn[],
      controlGroups?: Record<string, string[]>,
      controlGroupOrder?: string[],
      storageKeyDerivers?: Record<string, DerivedStorageKey>
    ): FormBuilder<TC, TS, TK> {
      return new FormBuilder(
        controls,
        controlOrder,
        sections,
        schema,
        effects ?? this._effects,
        preprocessors ?? this._preprocessors,
        controlGroups ?? this._controlGroups,
        controlGroupOrder ?? this._controlGroupOrder,
        storageKeyDerivers ?? this._storageKeyDerivers
      );
    }

    // -------------------------------------------------------------------------
    // Control Definition
    // -------------------------------------------------------------------------

    /**
     * Creates a typed derive helper that infers value types from control schemas.
     * The compute function receives both values (typed based on deps) and context.
     */
    protected createDeriveHelper() {
      return <K extends Extract<keyof TControls, string>, R>(
        deps: K[],
        compute: (values: { [P in K]: InferControlValue<TControls[P]> }, context: TContext) => R
      ): {
        deps: string[];
        compute: (values: Record<string, unknown>, context: TContext) => R;
      } => ({
        deps,
        compute: compute as (values: Record<string, unknown>, context: TContext) => R,
      });
    }

    /**
     * Creates a control definition helper that preserves literal types for key and input.
     * Use this inside defineControls callbacks to avoid needing `as const`.
     *
     * @example
     * .defineControls(({ control }) => [
     *   control('workflow', 'select', { schema: { output: z.string() }, props: { options: [...] } }),
     * ])
     */
    protected createControlHelper() {
      return <
        const TKey extends string,
        const TInputName extends InputNameOf<TInput>,
        const TSchema extends ControlSchema,
        const TConfig extends { schema: TSchema } & Omit<
          AnyControlDef<TInput, TContext> & { input: TInputName },
          'key' | 'input'
        >
      >(
        key: TKey,
        input: TInputName,
        config: TConfig
      ): {
        readonly key: TKey;
        readonly input: TInputName;
        readonly schema: TSchema;
      } & Omit<TConfig, 'schema'> =>
        ({
          key,
          input,
          ...config,
        } as any);
    }

    /** Combined helpers object passed to defineControls callbacks */
    private getHelpers() {
      return {
        controls: this._controls,
        derive: this.createDeriveHelper(),
        control: this.createControlHelper(),
      };
    }

    /**
     * Define controls with optional storage key for localStorage persistence.
     *
     * @param key - Optional storage key (static string or derived via derive helper)
     * @param controlDefs - Callback that receives { controls, derive, control } and returns control definitions
     *
     * The `control` helper preserves literal types for key and input, avoiding the need for `as const`.
     *
     * @example
     * // Using the control() helper for proper type inference
     * .defineControls(({ control }) => [
     *   control('workflow', 'select', { schema: { output: z.string() }, props: { options: [...] } }),
     * ])
     *
     * // Extending existing controls
     * .defineControls(({ controls }) => [
     *   { ...controls.aspectRatio, defaultValue: { value: '1:1', width: 512, height: 512 } },
     * ])
     *
     * // With static storage key
     * .defineControls('selectors', ({ control }) => [
     *   control('type', 'select', { schema: { output: z.string() }, props: { ... } }),
     * ])
     *
     * // With derived storage key (strongly typed)
     * .defineControls(
     *   (derive) => derive(['type', 'baseModel'], (v) => `${v.type}:${v.baseModel}`),
     *   ({ controls }) => [...]
     * )
     */
    // Overload 1: Callback returning array of controls (no key)
    defineControls<const TDefs extends readonly AnyControlDef<TInput, TContext>[]>(
      controlDefs: (helpers: {
        controls: TControls;
        derive: <K extends Extract<keyof TControls, string>, R>(
          deps: K[],
          compute: (values: { [P in K]: InferControlValue<TControls[P]> }, context: TContext) => R
        ) => { deps: string[]; compute: (values: Record<string, unknown>, context: TContext) => R };
        control: <
          TKey extends string,
          TInputName extends InputNameOf<TInput>,
          TConfig extends { schema: ControlSchema } & Omit<
            AnyControlDef<TInput, TContext> & { input: TInputName },
            'key' | 'input'
          >
        >(
          key: TKey,
          input: TInputName,
          config: TConfig
        ) => { readonly key: TKey; readonly input: TInputName } & TConfig;
      }) => TDefs
    ): FormBuilder<
      TControls & { [C in TDefs[number] as C['key']]: InferControlDef<C, TInput, TContext> },
      TSections,
      TSchemaKeys
    >;
    // Overload 2: Static key + callback
    defineControls<const TDefs extends readonly AnyControlDef<TInput, TContext>[]>(
      key: string,
      controlDefs: (helpers: {
        controls: TControls;
        derive: <K extends Extract<keyof TControls, string>, R>(
          deps: K[],
          compute: (values: { [P in K]: InferControlValue<TControls[P]> }, context: TContext) => R
        ) => { deps: string[]; compute: (values: Record<string, unknown>, context: TContext) => R };
        control: <
          TKey extends string,
          TInputName extends InputNameOf<TInput>,
          TConfig extends { schema: ControlSchema } & Omit<
            AnyControlDef<TInput, TContext> & { input: TInputName },
            'key' | 'input'
          >
        >(
          key: TKey,
          input: TInputName,
          config: TConfig
        ) => { readonly key: TKey; readonly input: TInputName } & TConfig;
      }) => TDefs
    ): FormBuilder<
      TControls & { [C in TDefs[number] as C['key']]: InferControlDef<C, TInput, TContext> },
      TSections,
      TSchemaKeys
    >;
    // Overload 3: Derived key (via callback) + controls callback
    defineControls<const TDefs extends readonly AnyControlDef<TInput, TContext>[]>(
      keyDeriver: (
        derive: <K extends Extract<keyof TControls, string>, R>(
          deps: K[],
          compute: (values: { [P in K]: InferControlValue<TControls[P]> }, context: TContext) => R
        ) => { deps: string[]; compute: (values: Record<string, unknown>, context: TContext) => R }
      ) => DerivedStorageKey,
      controlDefs: (helpers: {
        controls: TControls;
        derive: <K extends Extract<keyof TControls, string>, R>(
          deps: K[],
          compute: (values: { [P in K]: InferControlValue<TControls[P]> }, context: TContext) => R
        ) => { deps: string[]; compute: (values: Record<string, unknown>, context: TContext) => R };
        control: <
          TKey extends string,
          TInputName extends InputNameOf<TInput>,
          TConfig extends { schema: ControlSchema } & Omit<
            AnyControlDef<TInput, TContext> & { input: TInputName },
            'key' | 'input'
          >
        >(
          key: TKey,
          input: TInputName,
          config: TConfig
        ) => { readonly key: TKey; readonly input: TInputName } & TConfig;
      }) => TDefs
    ): FormBuilder<
      TControls & { [C in TDefs[number] as C['key']]: InferControlDef<C, TInput, TContext> },
      TSections,
      TSchemaKeys
    >;
    // Implementation
    defineControls<const TDefs extends readonly AnyControlDef<TInput, TContext>[]>(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      keyOrControlDefs: string | ((derive: any) => DerivedStorageKey) | ((helpers: any) => TDefs),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      controlDefsFn?: (helpers: any) => TDefs
    ): FormBuilder<
      TControls & { [C in TDefs[number] as C['key']]: InferControlDef<C, TInput, TContext> },
      TSections,
      TSchemaKeys
    > {
      let storageKey: string | DerivedStorageKey | undefined;
      let defs: TDefs;
      const helpers = this.getHelpers();
      const derive = this.createDeriveHelper();

      if (controlDefsFn !== undefined) {
        // Two-argument form: (key or keyDeriver, callback)
        if (typeof keyOrControlDefs === 'string') {
          storageKey = keyOrControlDefs;
        } else {
          // keyOrControlDefs is a function that receives derive and returns DerivedStorageKey
          storageKey = (keyOrControlDefs as (d: typeof derive) => DerivedStorageKey)(derive);
        }
        defs = controlDefsFn(helpers);
      } else if (typeof keyOrControlDefs === 'function') {
        // Single callback form: (callback) => controls
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        defs = (keyOrControlDefs as (helpers: any) => TDefs)(helpers);
      } else {
        throw new Error('Invalid arguments to defineControls');
      }

      const newControls = { ...this._controls };
      const newControlOrder = [...this._controlOrder];
      const controlKeys: string[] = [];

      for (const ctrl of defs) {
        const existingControl = this._controls[ctrl.key as keyof TControls] as
          | BaseControl
          | undefined;

        // If control already exists and new control has props, merge them
        let mergedCtrl = ctrl;
        if (existingControl && ctrl.props && existingControl.props) {
          mergedCtrl = {
            ...ctrl,
            props: { ...existingControl.props, ...ctrl.props },
          };
        }

        (newControls as any)[ctrl.key] = mergedCtrl;

        // Track definition order - only add if not already present
        if (!newControlOrder.includes(ctrl.key)) {
          newControlOrder.push(ctrl.key);
        }

        // Track control keys for storage grouping
        controlKeys.push(ctrl.key);
      }

      // Handle storage key assignment
      let newControlGroups = this._controlGroups;
      let newControlGroupOrder = this._controlGroupOrder;
      let newStorageKeyDerivers = this._storageKeyDerivers;

      if (storageKey !== undefined) {
        newControlGroups = { ...this._controlGroups };
        newControlGroupOrder = [...this._controlGroupOrder];
        newStorageKeyDerivers = { ...this._storageKeyDerivers };

        if (typeof storageKey === 'string') {
          // Static storage key - just add controls to the group
          const isNewGroup = !(storageKey in newControlGroups);
          newControlGroups[storageKey] = [...(newControlGroups[storageKey] ?? []), ...controlKeys];
          // Track group order - only add if this is a new group
          if (isNewGroup) {
            newControlGroupOrder.push(storageKey);
          }
        } else {
          // Derived storage key - generate a group name and store the deriver
          const derivedGroupName = `derived_${Object.keys(newStorageKeyDerivers).length}`;
          newControlGroups[derivedGroupName] = [
            ...(newControlGroups[derivedGroupName] ?? []),
            ...controlKeys,
          ];
          newStorageKeyDerivers[derivedGroupName] = storageKey;
          // Track group order
          newControlGroupOrder.push(derivedGroupName);
        }
      }

      return this.create(
        newControls as any,
        newControlOrder,
        this._sections,
        this._schema,
        undefined,
        undefined,
        newControlGroups,
        newControlGroupOrder,
        newStorageKeyDerivers
      );
    }

    // -------------------------------------------------------------------------
    // Section Definition
    // -------------------------------------------------------------------------

    defineSection<
      TName extends string,
      TLayoutName extends LayoutName,
      TElements extends SchemaElement[] = never[]
    >(
      name: TName,
      config: {
        layout: TLayoutName;
        rule?: Rule;
        defaultElements?: (
          b: ElementBuilder<Extract<keyof TControls, string>, TLayout, TSections>
        ) => TElements;
      } & LayoutPropsOf<TLayout, TLayoutName>
    ): FormBuilder<
      TControls,
      TSections & Record<TName, SectionDef<TLayout, TLayoutName>>,
      TSchemaKeys | ExtractKeys<TElements[number]>
    > {
      const { layout, rule, defaultElements, ...layoutProps } = config;
      const builder = this.createElementBuilder();
      const elements = defaultElements ? defaultElements(builder) : undefined;
      const sectionDef: SectionDef<TLayout, TLayoutName> = {
        layout,
        layoutProps: layoutProps as unknown as LayoutPropsOf<TLayout, TLayoutName>,
        ...(elements && { defaultElements: elements }),
        ...(rule && { rule }),
      };
      const newSections = { ...this._sections, [name]: sectionDef };
      return this.create(this._controls, this._controlOrder, newSections as any, this._schema);
    }

    // -------------------------------------------------------------------------
    // Element Builder Factory
    // -------------------------------------------------------------------------

    protected createElementBuilder(): ElementBuilder<
      Extract<keyof TControls, string>,
      TLayout,
      TSections
    > {
      type ControlKey = Extract<keyof TControls, string>;

      const controlAccessor = new Proxy({} as { [K in ControlKey]: ControlRef<K> }, {
        get: (_target, key: string): ControlRef => ({
          type: 'control',
          key,
        }),
      });

      const layoutAccessor = new Proxy(
        {} as {
          [T in LayoutNameOf<TLayout>]: <TElements extends SchemaElement[]>(
            config: { elements: TElements; rule?: Rule } & LayoutPropsOf<TLayout, T>
          ) => LayoutElement<T> & { readonly elements: TElements };
        },
        {
          get: (_target, layoutType: string) => {
            return (config: { elements: SchemaElement[]; rule?: Rule }): LayoutElement => {
              const { elements, rule, ...layoutProps } = config;
              return {
                type: layoutType,
                elements,
                ...(rule && { rule }),
                ...layoutProps,
              };
            };
          },
        }
      );

      const sections = this._sections;
      const sectionAccessor = new Proxy(
        {} as {
          [K in keyof TSections]: TSections[K] extends SectionDef<TLayout, infer TLayoutName>
            ? <TElements extends SchemaElement[]>(config?: {
                elements?: TElements;
                rule?: Rule;
              }) => SectionElement<TLayoutName> & { readonly elements: TElements }
            : never;
        },
        {
          get: (_target, sectionName: string) => {
            const sectionDef = sections[sectionName as keyof TSections];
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

      return {
        control: controlAccessor,
        layout: layoutAccessor,
        section: sectionAccessor,
      };
    }

    // -------------------------------------------------------------------------
    // Schema Definition
    // -------------------------------------------------------------------------

    elements<TElements extends ElementInput<TInput, TContext>[]>(
      build: (b: ElementBuilder<Extract<keyof TControls, string>, TLayout, TSections>) => TElements
    ): FormBuilder<
      TControls & MergeInlineControls<TElements, TInput, TContext>,
      TSections,
      TSchemaKeys | ExtractKeys<TElements[number]>
    > {
      const builder = this.createElementBuilder();
      const rawElements = build(builder);

      // Process elements: extract inline controls and convert to ControlRefs
      const newControls = { ...this._controls } as Record<string, BaseControl>;
      const newControlOrder = [...this._controlOrder];
      const processedElements = this.processElements(rawElements, newControls, newControlOrder);

      return this.create(
        newControls as TControls & MergeInlineControls<TElements, TInput, TContext>,
        newControlOrder,
        this._sections,
        [...this._schema, ...processedElements]
      );
    }

    /**
     * Process elements array: extract inline control definitions and convert to ControlRefs
     */
    protected processElements(
      elements: ElementInput<TInput, TContext>[],
      controls: Record<string, BaseControl>,
      controlOrder: string[]
    ): SchemaElement[] {
      return elements.map((el) => {
        // Check if this is an inline control definition (has key, input, schema)
        if ('key' in el && 'input' in el && 'schema' in el && !('type' in el)) {
          const controlDef = el as AnyControlDef<TInput, TContext>;
          // Add to controls
          controls[controlDef.key] = controlDef as unknown as BaseControl;
          // Track definition order
          if (!controlOrder.includes(controlDef.key)) {
            controlOrder.push(controlDef.key);
          }
          // Return a ControlRef instead
          return { type: 'control', key: controlDef.key } as ControlRef;
        }

        // If it's a layout/section with nested elements, process recursively
        if ('elements' in el && Array.isArray(el.elements)) {
          const layoutEl = el as LayoutElement;
          return {
            ...layoutEl,
            elements: this.processElements(
              layoutEl.elements as ElementInput<TInput, TContext>[],
              controls,
              controlOrder
            ),
          } as LayoutElement;
        }

        // Otherwise return as-is
        return el as SchemaElement;
      });
    }

    // -------------------------------------------------------------------------
    // Effects
    // -------------------------------------------------------------------------

    effects(
      build: (
        watch: EffectBuilderFn<TControls, unknown>
      ) => EffectDef<Simplify<TControls>, unknown, any>[]
    ): FormBuilder<TControls, TSections, TSchemaKeys> {
      let effectCounter = this._effects.length;

      const watchFn: EffectBuilderFn<TControls, unknown> = (keys, callback) => {
        return {
          watch: keys,
          run: callback as any,
        };
      };

      const newEffectDefs = build(watchFn);

      const newEffects: StoredEffect[] = newEffectDefs.map((def) => ({
        id: `effect_${effectCounter++}`,
        watch: def.watch as string[],
        run: def.run as (
          values: Record<string, unknown>,
          set: (key: string, value: unknown) => void,
          context: unknown
        ) => void,
      }));

      return this.create(this._controls, this._controlOrder, this._sections, this._schema, [
        ...this._effects,
        ...newEffects,
      ]);
    }

    // -------------------------------------------------------------------------
    // Output
    // -------------------------------------------------------------------------

    getSchema() {
      // Separate main schema elements from section elements
      const mainSchema: SchemaElement[] = [];
      const sections: Record<string, SchemaElement[]> = {};

      for (const element of this._schema) {
        // Check if this is a section element (has a name property)
        if ('name' in element && typeof element.name === 'string') {
          const sectionEl = element as SectionElement;
          // Wrap the section in an array with a single layout element
          sections[sectionEl.name] = [element];
        } else {
          mainSchema.push(element);
        }
      }

      const effects: SerializedEffect[] = this._effects.map((e) => ({
        id: e.id,
        watch: e.watch,
      }));

      const effectHandlers: Record<string, StoredEffect['run']> = {};
      for (const effect of this._effects) {
        effectHandlers[effect.id] = effect.run;
      }

      // Extract onChange handlers from controls
      const onChangeHandlers: Record<string, OnChangeFn<unknown>> = {};
      for (const [key, control] of Object.entries(this._controls) as [string, BaseControl][]) {
        if ('onChange' in control && typeof control.onChange === 'function') {
          onChangeHandlers[key] = control.onChange as OnChangeFn<unknown>;
        }
      }

      // Extract defaultValue resolvers (functions) from controls
      const defaultValueResolvers: Record<string, DefaultValueFn<unknown>> = {};
      for (const [key, control] of Object.entries(this._controls) as [string, BaseControl][]) {
        if ('defaultValue' in control && typeof control.defaultValue === 'function') {
          defaultValueResolvers[key] = control.defaultValue as DefaultValueFn<unknown>;
        }
      }

      /**
       * Resolves a control schema that may be a function or an object.
       * If the schema is a function, calls it with { props, context }.
       * Returns the resolved { input?, output } object.
       */
      const resolveControlSchema = (
        schema: BaseControl['schema'],
        props: Record<string, unknown> | undefined,
        context: unknown
      ): { input?: SchemaOrFn; output: SchemaOrFn } => {
        if (typeof schema === 'function') {
          return schema({ props: props ?? {}, context });
        }
        return schema;
      };

      /**
       * Resolves a schema that may be a function or a static schema.
       * If it's a function, calls it with { props, context }.
       */
      const resolveSchema = (
        schemaOrFn: SchemaOrFn,
        props: Record<string, unknown> | undefined,
        context: unknown
      ): z.ZodTypeAny => {
        if (typeof schemaOrFn === 'function') {
          return schemaOrFn({ props: props ?? {}, context });
        }
        return schemaOrFn;
      };

      /**
       * Validates input data (e.g., from URL params, localStorage).
       * Uses schema.input for type coercion, falls back to schema.output.
       * Returns only values that pass validation - invalid values are omitted.
       *
       * Processes controls in definition order so that:
       * 1. deriveProps can use already-validated values from earlier controls
       * 2. Schema functions receive the correct props
       */
      const validateInput = (
        data: Record<string, unknown>,
        context?: unknown
      ): Record<string, unknown> => {
        const validated: Record<string, unknown> = {};

        // Process in definition order for proper cascading
        for (const key of this._controlOrder) {
          const value = data[key];
          if (value === undefined) continue;

          const control = this._controls[key];
          if (!control) continue;

          // Compute derived props using already-validated values
          let resolvedProps = control.props ?? {};
          if (control.deriveProps) {
            const derivedProps = control.deriveProps.compute(validated, context as TContext);
            resolvedProps = { ...resolvedProps, ...derivedProps };
          }

          const schemaObj = resolveControlSchema(control.schema, resolvedProps, context);
          const schemaOrFn = schemaObj.input ?? schemaObj.output;
          const validationSchema = resolveSchema(schemaOrFn, resolvedProps, context);
          const result = validationSchema.safeParse(value);
          if (result.success) {
            validated[key] = result.data;
          }
        }

        // Also validate any keys not in controlOrder (shouldn't happen, but be safe)
        for (const [key, value] of Object.entries(data)) {
          if (key in validated || !this._controls[key]) continue;

          const control = this._controls[key];
          const schemaObj = resolveControlSchema(control.schema, control.props, context);
          const schemaOrFn = schemaObj.input ?? schemaObj.output;
          const validationSchema = resolveSchema(schemaOrFn, control.props, context);
          const result = validationSchema.safeParse(value);
          if (result.success) {
            validated[key] = result.data;
          }
        }

        return validated;
      };

      /**
       * Validates output data before submission.
       * Uses schema.output for strict validation.
       * Returns { success: true, data } or { success: false, errors }.
       *
       * Processes controls in definition order so that:
       * 1. deriveProps can use already-validated values from earlier controls
       * 2. Schema functions receive the correct props
       */
      const validateOutput = (
        data: Record<string, unknown>,
        context?: unknown
      ):
        | { success: true; data: Record<string, unknown> }
        | { success: false; errors: Record<string, string> } => {
        const errors: Record<string, string> = {};
        const validated: Record<string, unknown> = {};

        // Process in definition order for proper cascading
        for (const key of this._controlOrder) {
          const control = this._controls[key];
          if (!control) continue;

          const value = data[key];

          // Compute derived props using already-validated values
          let resolvedProps = control.props ?? {};
          if (control.deriveProps) {
            const derivedProps = control.deriveProps.compute(validated, context as TContext);
            resolvedProps = { ...resolvedProps, ...derivedProps };
          }

          const schemaObj = resolveControlSchema(control.schema, resolvedProps, context);
          const outputSchema = resolveSchema(schemaObj.output, resolvedProps, context);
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

      // Build controls output with all required fields
      const controlsOutput: Record<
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

      for (const [key, control] of Object.entries(this._controls) as [string, BaseControl][]) {
        controlsOutput[key] = {
          schema: control.schema,
          input: control.input,
          ...(control.defaultValue !== undefined && { defaultValue: control.defaultValue }),
          ...('transient' in control && { transient: (control as any).transient }),
          ...('excludeFromReset' in control && {
            excludeFromReset: (control as any).excludeFromReset,
          }),
          ...(control.props && { props: control.props }),
          ...(control.deriveProps && { deriveProps: control.deriveProps }),
          ...(control.hidden !== undefined && { hidden: control.hidden }),
        };
      }

      return {
        controls: controlsOutput,
        controlOrder: this._controlOrder,
        schema: mainSchema,
        sections,
        effects,
        effectHandlers,
        onChangeHandlers,
        defaultValueResolvers,
        controlGroups: this._controlGroups,
        controlGroupOrder: this._controlGroupOrder,
        storageKeyDerivers: this._storageKeyDerivers,
        validateInput,
        validateOutput,
      };
    }

    // -------------------------------------------------------------------------
    // Preprocessing
    // -------------------------------------------------------------------------

    preprocess(
      fn: (
        data: FormOutput<TControls, keyof TControls & string>
      ) => FormOutput<TControls, keyof TControls & string>
    ): FormBuilder<TControls, TSections, TSchemaKeys> {
      return this.create(
        this._controls,
        this._controlOrder,
        this._sections,
        this._schema,
        this._effects,
        [...this._preprocessors, fn as unknown as PreprocessorFn]
      );
    }

    createTransformer<TOutput>(
      transform: (data: FormOutput<TControls, TSchemaKeys>) => TOutput
    ): (data: FormOutput<TControls, TSchemaKeys>) => TOutput {
      const preprocessors = this._preprocessors;
      return (data): TOutput => {
        let processed = data as Record<string, unknown>;
        for (const preprocess of preprocessors) {
          processed = preprocess(processed);
        }
        return transform(processed as FormOutput<TControls, TSchemaKeys>);
      };
    }
  }

  return FormBuilder;
}

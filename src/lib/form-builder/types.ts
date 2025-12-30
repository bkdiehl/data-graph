import type { z } from 'zod';

// =============================================================================
// Base Types - Users extend these to add custom inputs/layouts
// =============================================================================

export interface BaseInput {
  type: string;
}

export interface BaseLayout {
  type: string;
}

// =============================================================================
// Type Utilities
// =============================================================================

/**
 * Extract the form values type from a form builder instance.
 * Uses the phantom $values type on the FormBuilder class.
 *
 * @example
 * ```typescript
 * const myForm = new FormBuilder().defineControls([...]);
 * type MyFormValues = InferFormValues<typeof myForm>;
 * // { controlKey1: string, controlKey2: number, ... }
 * ```
 */
export type InferFormValues<T> = T extends { $values: infer V } ? V : Record<string, unknown>;

export type InputNameOf<TInput extends BaseInput> = TInput['type'];
export type LayoutNameOf<TLayout extends BaseLayout> = TLayout['type'];

export type GetInputOf<TInput extends BaseInput, T extends InputNameOf<TInput>> = Extract<
  TInput,
  { type: T }
>;

export type GetLayoutOf<TLayout extends BaseLayout, T extends LayoutNameOf<TLayout>> = Extract<
  TLayout,
  { type: T }
>;

export type InputPropsOf<TInput extends BaseInput, T extends InputNameOf<TInput>> = Omit<
  GetInputOf<TInput, T>,
  'type'
>;

export type LayoutPropsOf<TLayout extends BaseLayout, T extends LayoutNameOf<TLayout>> = Omit<
  GetLayoutOf<TLayout, T>,
  'type'
>;

// =============================================================================
// Control Definition
// =============================================================================

// Callback types for control handlers
export type DefaultValueFn<TValue, TDefaults = Record<string, unknown>> = (
  defaults: TDefaults
) => TValue;

export type OnChangeFn<TValue> = (
  value: TValue,
  helpers: {
    set: (key: string, value: unknown) => void;
    get: (key: string) => unknown;
  }
) => void;

/**
 * DeriveProps allows dynamic component props based on other control values and/or context.
 *
 * Use the derive() helper to create a DeriveProps with typed dependencies:
 * - `derive(['baseModel'], (values, context) => ({ ... }))` - derive from values and context
 * - `derive([], (_, context) => ({ ... }))` - derive from context only (empty deps)
 */
export interface DeriveProps<TContext = unknown> {
  deps: string[];
  compute: (values: Record<string, unknown>, context: TContext) => Record<string, unknown>;
}

/**
 * DeriveHidden allows dynamic visibility based on other control values.
 * The compute function receives form values and optional context (external data).
 */
export interface DeriveHidden<TContext = unknown> {
  deps: string[];
  compute: (values: Record<string, unknown>, context: TContext) => boolean;
}

/**
 * DeriveSchema allows dynamic schema generation based on control props and context.
 * Returns an object with optional input and output schemas.
 * - input: Schema for coercing external input values (URL params, localStorage)
 * - output: Schema for validating final form values
 */
export interface DeriveSchemaResult {
  input?: z.ZodTypeAny;
  output?: z.ZodTypeAny;
}

export type DeriveSchemaFn<TProps = Record<string, unknown>, TContext = unknown> = (
  props: TProps,
  context: TContext
) => DeriveSchemaResult;

/**
 * Arguments passed to schema functions.
 * TProps is automatically inferred from the control's input type.
 */
export interface SchemaFnArgs<TContext = unknown, TProps = Record<string, unknown>> {
  props: TProps;
  context: TContext;
}

/**
 * Function that derives a schema based on props and context.
 * Used for dynamic schema generation where the schema depends on control configuration.
 */
export type SchemaFn<TContext = unknown, TProps = Record<string, unknown>> = (
  args: SchemaFnArgs<TContext, TProps>
) => z.ZodTypeAny;

/**
 * Schema can be either a static Zod schema or a function that derives one.
 */
export type SchemaOrFn<TContext = unknown, TProps = Record<string, unknown>> =
  | z.ZodTypeAny
  | SchemaFn<TContext, TProps>;

/**
 * Schema definition for a control (object form).
 * - input: Schema for coercing external values (URL params, localStorage)
 * - output: Schema for validating final form values and type inference
 *
 * Each can be either a static Zod schema or a function ({ props, context }) => schema
 */
export interface ControlSchemaObject<
  TValue = unknown,
  TContext = unknown,
  TProps = Record<string, unknown>,
> {
  /** Schema for coercing external input values. Falls back to output if not provided. */
  readonly input?: SchemaOrFn<TContext, TProps>;
  /** Schema for validating output values. Required for type inference. */
  readonly output: z.ZodType<TValue> | SchemaFn<TContext, TProps>;
}

/**
 * Function that returns schema definition based on props and context.
 * Use this when the entire schema structure depends on control configuration.
 * TProps is automatically inferred from the control's input type.
 */
export type ControlSchemaFn<
  TValue = unknown,
  TContext = unknown,
  TProps = Record<string, unknown>,
> = (args: SchemaFnArgs<TContext, TProps>) => ControlSchemaObject<TValue, TContext, TProps>;

/**
 * Schema definition for a control.
 * Can be either an object with input/output schemas, or a function that returns such an object.
 * TProps is automatically inferred from the control's input type.
 */
export type ControlSchema<TValue = unknown, TContext = unknown, TProps = Record<string, unknown>> =
  | ControlSchemaObject<TValue, TContext, TProps>
  | ControlSchemaFn<TValue, TContext, TProps>;

export type ControlDef<
  TKey extends string,
  TInput extends BaseInput,
  TInputName extends InputNameOf<TInput>,
  TValue = unknown,
  TContext = unknown,
> = {
  // Control identity - fixed, never changes
  readonly key: TKey;
  readonly input: TInputName;
  /** Schema for input coercion and output validation. Props are typed based on input type. */
  readonly schema: ControlSchema<TValue, TContext, InputPropsOf<TInput, TInputName>>;
  readonly defaultValue?: TValue | DefaultValueFn<TValue>;
  readonly transient?: boolean; // If true, excluded from transformer output
  readonly excludeFromReset?: boolean; // If true, value is preserved when reset() is called

  // Static component props
  readonly props?: InputPropsOf<TInput, TInputName>;

  // Dynamic component props via watch() - merged over static props at render time
  readonly deriveProps?: DeriveProps<TContext>;

  // Visibility control - use DeriveHidden for dynamic visibility with selective subscriptions
  readonly hidden?: boolean | DeriveHidden<TContext>;

  // Legacy: onChange handler (to be moved to handlers system later)
  readonly onChange?: OnChangeFn<TValue>;
};

/**
 * Control definition type that correlates the `input` type with the `schema` props type.
 *
 * This is a discriminated union - when TypeScript sees `input: 'slider'`, it narrows
 * the schema's props type to `InputPropsOf<TInput, 'slider'>` automatically.
 *
 * This means schema callbacks get properly typed props without manual casting:
 * ```typescript
 * {
 *   key: 'quantity',
 *   input: 'slider',
 *   props: { min: 1, max: 10 },
 *   schema: ({ props }) => {
 *     // props.min and props.max are typed as number!
 *     return { output: z.number().min(props.min).max(props.max) };
 *   },
 * }
 * ```
 */
export type AnyControlDef<TInput extends BaseInput, TContext = unknown> = {
  [I in InputNameOf<TInput>]: {
    // Control identity
    readonly key: string;
    readonly input: I;
    /** Schema for input coercion and output validation. Props are typed based on input type. */
    readonly schema: ControlSchema<unknown, TContext, InputPropsOf<TInput, I>>;
    readonly defaultValue?: unknown | DefaultValueFn<unknown>;
    readonly transient?: boolean;
    readonly excludeFromReset?: boolean;

    // Static component props - loose type to allow any props
    // The schema callback gets the strongly typed props based on input type
    readonly props?: Record<string, unknown>;

    // Dynamic component props via watch() - merged over static props at render time
    readonly deriveProps?: DeriveProps<TContext>;

    // Visibility control - use DeriveHidden for dynamic visibility with selective subscriptions
    readonly hidden?: boolean | DeriveHidden<TContext>;

    // Legacy: onChange handler (using any to allow variance with specific value types)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    readonly onChange?: OnChangeFn<any>;
  };
}[InputNameOf<TInput>];

/** Helper to extract value type from schema output (static or function) */
type InferSchemaOutput<T> = T extends z.ZodType<infer V>
  ? V
  : T extends (...args: any[]) => z.ZodType<infer V>
  ? V
  : unknown;

/** Helper to extract value type from ControlSchema (object or function) */
type InferControlSchemaOutput<T> = T extends { output: infer O }
  ? InferSchemaOutput<O>
  : T extends (...args: any[]) => { output: infer O }
  ? InferSchemaOutput<O>
  : unknown;

export type InferControlDef<T, TInput extends BaseInput, TContext = unknown> = T extends {
  key: infer K;
  input: infer I;
  schema: infer S;
}
  ? K extends string
    ? I extends InputNameOf<TInput>
      ? ControlDef<K, TInput, I, InferControlSchemaOutput<S>, TContext>
      : never
    : never
  : never;

// =============================================================================
// Schema Elements
// =============================================================================

export interface ControlRef<K extends string = string> {
  readonly type: 'control';
  readonly key: K;
  // Additional properties can be spread in as overrides for the control's input
  [key: string]: unknown;
}

export interface LayoutElement<TType extends string = string> {
  readonly type: TType;
  readonly name?: string;
  readonly elements: readonly SchemaElement[];
  readonly rule?: Rule;
  [key: string]: unknown;
}

export interface SectionElement<TType extends string = string> extends LayoutElement<TType> {
  readonly name: string;
}

export type SchemaElement = ControlRef | LayoutElement | SectionElement;

// Element that can be either a SchemaElement or an inline control definition
export type ElementInput<TInput extends BaseInput, TContext = unknown> =
  | SchemaElement
  | AnyControlDef<TInput, TContext>;

// =============================================================================
// Rules
// =============================================================================

export type RuleCondition =
  | { field: string; equals: unknown }
  | { field: string; notEquals: unknown }
  | { and: RuleCondition[] }
  | { or: RuleCondition[] };

export type RuleEffect = 'ENABLE' | 'DISABLE';

export interface Rule {
  effect: RuleEffect;
  condition: RuleCondition;
}

// =============================================================================
// Section Definition
// =============================================================================

export interface SectionDef<TLayout extends BaseLayout, TLayoutName extends LayoutNameOf<TLayout>> {
  layout: TLayoutName;
  layoutProps: LayoutPropsOf<TLayout, TLayoutName>;
  defaultElements?: SchemaElement[];
  rule?: Rule;
}

export interface SectionOutput {
  layout: string;
  elements: SchemaElement[];
  rule?: Rule;
  [key: string]: unknown;
}

// =============================================================================
// Form Output Type Utilities
// =============================================================================

/**
 * Infer the value type from a schema that may be static or a function.
 * - If it's a ZodType<V>, we infer V
 * - If it's a SchemaFn, we infer from the function's return type
 */
type InferSchemaValue<T> = T extends z.ZodType<infer V>
  ? V
  : T extends (...args: any[]) => z.ZodType<infer V>
  ? V
  : unknown;

/**
 * Extract the output schema value type from a ControlSchema.
 * - If schema is an object with output, extract from output
 * - If schema is a function, extract from the function's return type
 */
type InferControlSchemaValue<T> = T extends { output: infer O }
  ? InferSchemaValue<O>
  : T extends (...args: any[]) => { output: infer O }
  ? InferSchemaValue<O>
  : unknown;

type ValueForKey<
  K extends string,
  TControls extends Record<string, { schema: ControlSchema }>
> = K extends keyof TControls ? InferControlSchemaValue<TControls[K]['schema']> : never;

// Filter out keys where the control has transient: true
type NonTransientKeys<
  TControls extends Record<string, { schema: ControlSchema }>,
  TKeys extends string
> = {
  [K in TKeys]: K extends keyof TControls
    ? TControls[K] extends { transient: true }
      ? never
      : K
    : never;
}[TKeys];

export type FormOutput<
  TControls extends Record<string, { schema: ControlSchema }>,
  TSchemaKeys extends string
> = {
  [K in NonTransientKeys<TControls, TSchemaKeys & keyof TControls & string>]: ValueForKey<
    K,
    TControls
  >;
};

// =============================================================================
// Effects System
// =============================================================================

export interface SerializedEffect {
  watch: string[];
  id: string;
}

export type StoredEffect<TContext = unknown> = {
  id: string;
  watch: string[];
  run: (
    values: Record<string, unknown>,
    set: (key: string, value: unknown) => void,
    context: TContext
  ) => void;
};

// =============================================================================
// Element Builder Types
// =============================================================================

type ControlAccessor<TControlKeys extends string> = {
  [K in TControlKeys]: ControlRef<K>;
};

type LayoutAccessor<TLayout extends BaseLayout> = {
  [T in LayoutNameOf<TLayout>]: <TElements extends SchemaElement[]>(
    config: { elements: TElements; rule?: Rule } & LayoutPropsOf<TLayout, T>
  ) => LayoutElement<T> & { readonly elements: TElements };
};

type SectionAccessor<
  TSections extends Record<string, SectionDef<any, any>>,
  TLayout extends BaseLayout
> = {
  [K in keyof TSections]: TSections[K] extends SectionDef<TLayout, infer TLayoutName>
    ? <TElements extends SchemaElement[]>(config?: {
        elements?: TElements;
        rule?: Rule;
      }) => SectionElement<TLayoutName> & { readonly elements: TElements }
    : never;
};

export interface ElementBuilder<
  TControlKeys extends string,
  TLayout extends BaseLayout,
  TSections extends Record<string, SectionDef<TLayout, any>>
> {
  control: ControlAccessor<TControlKeys>;
  layout: LayoutAccessor<TLayout>;
  section: SectionAccessor<TSections, TLayout>;
}

// =============================================================================
// Storage Types
// =============================================================================

/**
 * Function that derives a storage key from form values.
 * Used for dynamic storage grouping based on form state (e.g., per base model).
 */
export type StorageKeyDeriver = (values: Record<string, unknown>) => string;

/**
 * Result of the derive helper for storage keys.
 * Contains dependencies and compute function, similar to deriveProps.
 * The compute function signature matches the derive helper output for type compatibility.
 */
export type DerivedStorageKey = {
  deps: string[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  compute: (values: Record<string, unknown>, context?: any) => string;
};

// =============================================================================
// Form Schema (output of getSchema())
// =============================================================================

export interface FormSchemaControl {
  /** Schema definition - can be an object { input?, output } or a function (props, context, value) => { input?, output } */
  schema: ControlSchema;
  defaultValue?: unknown;
  transient?: boolean;
  excludeFromReset?: boolean;
  /** Input type name for component lookup */
  input: string;
  /** Static component props */
  props?: Record<string, unknown>;
  /** Dynamic component props via watch() - merged over static props at render time */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  deriveProps?: DeriveProps<any>;
  /** Visibility control - use DeriveHidden for dynamic visibility with selective subscriptions */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  hidden?: boolean | DeriveHidden<any>;
}

export interface FormSchema<TContext = unknown> {
  controls: Record<string, FormSchemaControl>;
  /** Control keys in definition order - used for ordered initialization */
  controlOrder: string[];
  schema: SchemaElement[];
  /** Named sections - each section is an array of schema elements (typically one layout element) */
  sections: Record<string, SchemaElement[]>;
  effects: SerializedEffect[];
  effectHandlers: Record<string, StoredEffect<TContext>['run']>;
  onChangeHandlers: Record<string, OnChangeFn<unknown>>;
  defaultValueResolvers: Record<string, DefaultValueFn<unknown>>;
  /** Control groups - maps group names to arrays of control keys */
  controlGroups: Record<string, string[]>;
  /** Control group order - groups in the order they were defined */
  controlGroupOrder: string[];
  /** Storage key derivers - maps group names to functions that derive storage keys from values */
  storageKeyDerivers: Record<string, DerivedStorageKey>;
  /** Validates input data using inputSchemas. Returns only valid values. */
  validateInput: (data: Record<string, unknown>, context?: unknown) => Record<string, unknown>;
  /** Validates output data using output schemas. Returns success/errors. */
  validateOutput: (
    data: Record<string, unknown>,
    context?: unknown
  ) =>
    | { success: true; data: Record<string, unknown> }
    | { success: false; errors: Record<string, string> };
}

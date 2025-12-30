import { z, type ZodTypeAny } from 'zod';
import { DataGraph } from '../data-pipeline/data-pipeline';
import type {
  BaseInput,
  BaseLayout,
  InputNameOf,
  InputPropsOf,
  LayoutNameOf,
  LayoutPropsOf,
  ControlRef,
  SchemaElement,
  SectionElement,
  Rule,
  SectionDef,
  DeriveHidden,
} from '../form-builder/types';

// =============================================================================
// Types
// =============================================================================

type Merge<A, B> = A & B;

/** Node definition returned by a control factory */
export type ControlNodeDef<
  TInput extends BaseInput,
  TInputName extends InputNameOf<TInput>,
  TValue = unknown
> = {
  input?: ZodTypeAny;
  output: ZodTypeAny;
  defaultValue?: TValue;
  props?: InputPropsOf<TInput, TInputName>;
};

/** Factory function for control nodes */
export type ControlFactory<
  TCtx,
  TInput extends BaseInput,
  TInputName extends InputNameOf<TInput>,
  TValue = unknown
> = (ctx: TCtx) => ControlNodeDef<TInput, TInputName, TValue>;

/** Static control definition (no dependencies) */
export type StaticControlDef<
  TInput extends BaseInput,
  TInputName extends InputNameOf<TInput>,
  TValue = unknown
> = ControlNodeDef<TInput, TInputName, TValue>;

/** Control metadata stored alongside the graph */
export interface ControlMeta<TInput extends BaseInput, TContext = unknown> {
  inputType: InputNameOf<TInput>;
  hidden?: boolean | DeriveHidden<TContext>;
  transient?: boolean;
  excludeFromReset?: boolean;
}

/** Stored section definition */
interface StoredSection<TLayout extends BaseLayout> {
  layout: LayoutNameOf<TLayout>;
  layoutProps: Record<string, unknown>;
  defaultElements?: SchemaElement[];
  rule?: Rule;
}

// =============================================================================
// FormGraph - DataGraph extended with form-specific features
// =============================================================================

/**
 * FormGraph extends DataGraph to add form-specific features:
 * - Typed control definitions with input types and props
 * - Section/layout definitions for UI rendering
 * - Control metadata (hidden, transient, etc.)
 *
 * @example
 * ```typescript
 * const form = createFormGraph<MyInputs, MyLayouts>()
 *   .control('model', 'select', {
 *     output: z.string(),
 *     defaultValue: 'sd15',
 *     props: { options: ['sd15', 'sdxl', 'flux'] },
 *   })
 *   .control('steps', 'slider', (ctx) => ({
 *     output: z.number(),
 *     defaultValue: 20,
 *     props: {
 *       min: 1,
 *       max: ctx.model === 'flux' ? 50 : 100,
 *     },
 *   }), ['model'])
 *   .effect((ctx, set) => {
 *     if (ctx.model === 'sd15') set('steps', 20);
 *   }, ['model']);
 * ```
 */
export class FormGraph<
  TCtx extends Record<string, unknown> = {},
  TInput extends BaseInput = BaseInput,
  TLayout extends BaseLayout = BaseLayout,
  TContext = unknown
> extends DataGraph<TCtx> {
  protected _controlMeta: Map<string, ControlMeta<TInput, TContext>> = new Map();
  protected _controlOrder: string[] = [];
  protected _sections: Map<string, StoredSection<TLayout>> = new Map();
  protected _schema: SchemaElement[] = [];

  // ---------------------------------------------------------------------------
  // Control Definition
  // ---------------------------------------------------------------------------

  /**
   * Define a control with a static definition (no dependencies).
   */
  control<
    const K extends string,
    const TInputName extends InputNameOf<TInput>,
    TValue,
    Def extends StaticControlDef<TInput, TInputName, TValue>
  >(
    key: K,
    inputType: TInputName,
    def: Def,
    options?: {
      hidden?: boolean | DeriveHidden<TContext>;
      transient?: boolean;
      excludeFromReset?: boolean;
    }
  ): FormGraph<
    Merge<TCtx, { [P in K]: z.output<Def['output']> }>,
    TInput,
    TLayout,
    TContext
  >;

  /**
   * Define a control with a factory function (with dependencies).
   */
  control<
    const K extends string,
    const TInputName extends InputNameOf<TInput>,
    const Deps extends readonly (keyof TCtx & string)[],
    TValue,
    Factory extends ControlFactory<TCtx, TInput, TInputName, TValue>
  >(
    key: K,
    inputType: TInputName,
    factory: Factory,
    deps: Deps,
    options?: {
      hidden?: boolean | DeriveHidden<TContext>;
      transient?: boolean;
      excludeFromReset?: boolean;
    }
  ): FormGraph<
    Merge<TCtx, { [P in K]: z.output<ReturnType<Factory>['output']> }>,
    TInput,
    TLayout,
    TContext
  >;

  // Implementation
  control(
    key: string,
    inputType: string,
    defOrFactory: StaticControlDef<TInput, any, any> | ControlFactory<TCtx, TInput, any, any>,
    depsOrOptions?: readonly string[] | { hidden?: boolean | DeriveHidden<TContext>; transient?: boolean; excludeFromReset?: boolean },
    maybeOptions?: { hidden?: boolean | DeriveHidden<TContext>; transient?: boolean; excludeFromReset?: boolean }
  ): FormGraph<any, TInput, TLayout, TContext> {
    // Determine if we have a factory (function) or static def (object)
    const isFactory = typeof defOrFactory === 'function';

    // Parse arguments based on overload
    let deps: readonly string[] = [];
    let options: { hidden?: boolean | DeriveHidden<TContext>; transient?: boolean; excludeFromReset?: boolean } | undefined;

    if (isFactory) {
      deps = (depsOrOptions as readonly string[]) ?? [];
      options = maybeOptions;
    } else {
      // Static def - depsOrOptions is actually options
      options = depsOrOptions as typeof options;
    }

    // Add the node to the graph
    if (isFactory) {
      // Factory with dependencies - wrap to extract just the node def parts
      const nodeFactory = (ctx: TCtx) => {
        const result = (defOrFactory as ControlFactory<TCtx, TInput, any, any>)(ctx);
        return {
          input: result.input,
          output: result.output,
          defaultValue: result.defaultValue,
        };
      };
      super.node(key, nodeFactory as any, deps as any);
    } else {
      // Static definition - pass the def directly
      const staticDef = defOrFactory as StaticControlDef<TInput, any, any>;
      super.node(key, {
        input: staticDef.input,
        output: staticDef.output,
        defaultValue: staticDef.defaultValue,
      } as any);
    }

    // Store control metadata
    this._controlMeta.set(key, {
      inputType: inputType as InputNameOf<TInput>,
      hidden: options?.hidden,
      transient: options?.transient,
      excludeFromReset: options?.excludeFromReset,
    });

    // Track control order
    if (!this._controlOrder.includes(key)) {
      this._controlOrder.push(key);
    }

    return this as any;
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
  ): this {
    const { layout, rule, defaultElements, ...layoutProps } = config;
    this._sections.set(name, {
      layout,
      layoutProps,
      defaultElements,
      rule,
    });
    return this;
  }

  /**
   * Define the form's element schema (layout structure).
   */
  elements(
    build: (b: {
      control: { [K in keyof TCtx & string]: ControlRef<K> };
      section: Record<string, (config?: { elements?: SchemaElement[]; rule?: Rule }) => SectionElement>;
    }) => SchemaElement[]
  ): this {
    // Create control accessor proxy
    const controlAccessor = new Proxy({} as { [K in keyof TCtx & string]: ControlRef<K> }, {
      get: (_target, key: string): ControlRef => ({
        type: 'control',
        key,
      }),
    });

    // Create section accessor proxy
    const sectionAccessor = new Proxy(
      {} as Record<string, (config?: { elements?: SchemaElement[]; rule?: Rule }) => SectionElement>,
      {
        get: (_target, sectionName: string) => {
          const sectionDef = this._sections.get(sectionName);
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
    this._schema = [...this._schema, ...rawElements];

    return this;
  }

  // ---------------------------------------------------------------------------
  // Schema Output
  // ---------------------------------------------------------------------------

  /**
   * Get control metadata for rendering.
   */
  getControlMeta(key: string): ControlMeta<TInput, TContext> | undefined {
    return this._controlMeta.get(key);
  }

  /**
   * Get all control keys in definition order.
   */
  getControlOrder(): string[] {
    return [...this._controlOrder];
  }

  /**
   * Get the element schema for rendering.
   */
  getElementSchema(): SchemaElement[] {
    return [...this._schema];
  }

  /**
   * Get props for a control at the current state.
   * Re-evaluates the control factory to get current props.
   */
  getControlProps<K extends keyof TCtx & string>(key: K): Record<string, unknown> | undefined {
    // This would need access to the node factory, which is stored in DataGraph.entries
    // For now, return undefined - we'd need to expose this from DataGraph
    return undefined;
  }

  // ---------------------------------------------------------------------------
  // Clone
  // ---------------------------------------------------------------------------

  /**
   * Clone this form graph to create a variant.
   */
  clone(): FormGraph<TCtx, TInput, TLayout, TContext> {
    const cloned = new FormGraph<TCtx, TInput, TLayout, TContext>();

    // Clone the base DataGraph
    const baseClone = super.clone();
    // Copy entries from base clone (hacky but works)
    (cloned as any).entries = (baseClone as any).entries;
    (cloned as any)._debug = (baseClone as any)._debug;

    // Clone form-specific data
    cloned._controlMeta = new Map(this._controlMeta);
    cloned._controlOrder = [...this._controlOrder];
    cloned._sections = new Map(this._sections);
    cloned._schema = [...this._schema];

    return cloned;
  }
}

// =============================================================================
// Factory Function
// =============================================================================

/**
 * Create a new FormGraph instance with type parameters for inputs/layouts.
 *
 * @example
 * ```typescript
 * interface MyInputs extends BaseInput {
 *   type: 'text' | 'slider' | 'select';
 * }
 * interface SliderInput extends MyInputs {
 *   type: 'slider';
 *   min: number;
 *   max: number;
 *   step?: number;
 * }
 *
 * const form = createFormGraph<MyInputs, MyLayouts>()
 *   .control('steps', 'slider', {
 *     output: z.number(),
 *     defaultValue: 20,
 *     props: { min: 1, max: 100 },
 *   });
 * ```
 */
export function createFormGraph<
  TInput extends BaseInput = BaseInput,
  TLayout extends BaseLayout = BaseLayout,
  TContext = unknown
>(): FormGraph<{}, TInput, TLayout, TContext> {
  return new FormGraph<{}, TInput, TLayout, TContext>();
}

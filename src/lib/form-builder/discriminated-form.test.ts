/**
 * Discriminated Form Builder - Type Exploration
 *
 * Goal: Build forms compositionally where sub-forms are rendered based on
 * discriminator values, and TypeScript infers the correct discriminated union type.
 *
 * Key insight: Sub-forms are themselves FormBuilder instances, enabling:
 * - Reuse across different parent forms
 * - Natural nesting (sub-form can have its own discriminators)
 * - Consistent API throughout
 */

import { z } from 'zod';

// =============================================================================
// Core Types
// =============================================================================

/** Control definition */
interface ControlDef<TSchema extends z.ZodType = z.ZodType> {
  type: string;
  schema: TSchema;
  label?: string;
  props?: Record<string, unknown>;
}

/** Extract the TypeScript type from a control's schema */
type InferControlType<T extends ControlDef> = z.infer<T['schema']>;

/** Extract types from a controls record */
type InferControlsType<T extends Record<string, ControlDef>> = {
  [K in keyof T]: InferControlType<T[K]>;
};

// =============================================================================
// FormBuilder Interface
// =============================================================================

/**
 * FormBuilder that tracks both controls and the inferred discriminated union type.
 * TDataType represents what the form data looks like (can be a union for discriminated forms).
 */
interface FormBuilder<
  TControls extends Record<string, ControlDef> = Record<string, ControlDef>,
  TDataType = InferControlsType<TControls>,
> {
  readonly controls: TControls;

  /**
   * Add a discriminator that branches based on a control's value.
   * Each branch is itself a FormBuilder, enabling nesting.
   */
  discriminate<
    TKey extends keyof TControls & string,
    // Use `any, any` to accept any FormBuilder instance regardless of its specific type params
    TBranches extends Record<string, FormBuilder<any, any>>,
  >(
    key: TKey,
    branches: TBranches
  ): FormBuilder<
    TControls,
    // Create discriminated union: for each branch, combine base + discriminator value + branch data
    {
      [BranchKey in keyof TBranches]: Omit<InferControlsType<TControls>, TKey> &
        { [K in TKey]: BranchKey & string } &
        InferFormDataType<TBranches[BranchKey]>;
    }[keyof TBranches]
  >;

  /**
   * Create a transformer that receives the discriminated union type.
   */
  createTransformer<TOutput>(
    fn: (data: TDataType) => TOutput
  ): { transform: (data: TDataType) => TOutput };

  /** The inferred data type (for external type extraction) */
  readonly _dataType: TDataType;
}

/** Extract the data type from a FormBuilder */
type InferFormDataType<T extends FormBuilder<any, any>> = T['_dataType'];

// =============================================================================
// Builder Implementation
// =============================================================================

function control<TSchema extends z.ZodType>(
  type: string,
  schema: TSchema,
  props?: { label?: string } & Record<string, unknown>
): ControlDef<TSchema> {
  return { type, schema, ...props };
}

/**
 * Create a new FormBuilder with the given controls.
 */
function form<TControls extends Record<string, ControlDef>>(
  controls: TControls
): FormBuilder<TControls, InferControlsType<TControls>> {
  return {
    controls,

    discriminate(key, branches) {
      // Runtime: store discriminator info for rendering
      // Type-level: transform TDataType into a discriminated union
      const newBuilder = {
        ...this,
        _discriminators: {
          ...(this as any)._discriminators,
          [key]: branches,
        },
      };
      return newBuilder as any;
    },

    createTransformer(fn) {
      return { transform: fn };
    },

    _dataType: undefined as any,
  };
}

// =============================================================================
// Test: Sub-forms as FormBuilder instances
// =============================================================================

// Define sub-forms as standalone FormBuilders (reusable!)
const fluxForm = form({
  guidance: control('slider', z.number().min(0).max(10)),
  fluxSteps: control('slider', z.number().min(1).max(50)),
});

const sd1Form = form({
  cfgScale: control('slider', z.number().min(1).max(30)),
  sd1Steps: control('slider', z.number().min(1).max(150)),
  sampler: control('select', z.enum(['euler', 'ddim', 'dpm'])),
});

const sdxlForm = form({
  cfgScale: control('slider', z.number().min(1).max(30)),
  sdxlSteps: control('slider', z.number().min(1).max(150)),
  refiner: control('switch', z.boolean()),
});

// Compose into a parent form with discriminator
const generationForm = form({
  prompt: control('text', z.string()),
  baseModel: control('select', z.enum(['Flux', 'SD1', 'SDXL'])),
}).discriminate('baseModel', {
  Flux: fluxForm,
  SD1: sd1Form,
  SDXL: sdxlForm,
});

// Extract the type
type GenerationFormData = InferFormDataType<typeof generationForm>;

// Type assertion: the resulting type should be a discriminated union like:
// | { prompt: string; baseModel: 'Flux'; guidance: number; fluxSteps: number }
// | { prompt: string; baseModel: 'SD1'; cfgScale: number; sd1Steps: number; sampler: 'euler' | 'ddim' | 'dpm' }
// | { prompt: string; baseModel: 'SDXL'; cfgScale: number; sdxlSteps: number; refiner: boolean }
type _AssertFluxBranch = Extract<GenerationFormData, { baseModel: 'Flux' }>['guidance']; // Should be: number
type _AssertSD1Branch = Extract<GenerationFormData, { baseModel: 'SD1' }>['sampler']; // Should be: 'euler' | 'ddim' | 'dpm'
type _AssertSDXLBranch = Extract<GenerationFormData, { baseModel: 'SDXL' }>['refiner']; // Should be: boolean

// Test: TypeScript should infer a discriminated union
function testGenerationForm(data: GenerationFormData) {
  // Common field - always available
  console.log(data.prompt);

  // Discriminated access
  if (data.baseModel === 'Flux') {
    console.log(data.guidance);
    console.log(data.fluxSteps);
    // @ts-expect-error - cfgScale doesn't exist on Flux branch
    console.log(data.cfgScale);
  }

  if (data.baseModel === 'SD1') {
    console.log(data.cfgScale);
    console.log(data.sd1Steps);
    console.log(data.sampler);
    // @ts-expect-error - guidance doesn't exist on SD1 branch
    console.log(data.guidance);
  }

  if (data.baseModel === 'SDXL') {
    console.log(data.cfgScale);
    console.log(data.sdxlSteps);
    console.log(data.refiner);
    // @ts-expect-error - sampler doesn't exist on SDXL branch
    console.log(data.sampler);
  }
}

// =============================================================================
// Test: Nested Discriminators
// =============================================================================

// Sub-form with its own discriminator
const eulerForm = form({
  eulerVariant: control('select', z.enum(['normal', 'ancestral'])),
});

const ddimForm = form({
  ddimEta: control('slider', z.number().min(0).max(1)),
});

const sd1WithSamplerForm = form({
  cfgScale: control('slider', z.number()),
  steps: control('slider', z.number()),
  sampler: control('select', z.enum(['euler', 'ddim'])),
}).discriminate('sampler', {
  euler: eulerForm,
  ddim: ddimForm,
});

// Now use this nested form in the parent
const nestedGenerationForm = form({
  prompt: control('text', z.string()),
  baseModel: control('select', z.enum(['Flux', 'SD1'])),
}).discriminate('baseModel', {
  Flux: fluxForm,
  SD1: sd1WithSamplerForm, // Has nested discriminator!
});

type NestedFormData = InferFormDataType<typeof nestedGenerationForm>;

// Test nested discriminator
function testNestedForm(data: NestedFormData) {
  console.log(data.prompt);

  if (data.baseModel === 'Flux') {
    console.log(data.guidance);
  }

  if (data.baseModel === 'SD1') {
    console.log(data.cfgScale);
    console.log(data.steps);

    // Nested discriminator
    if (data.sampler === 'euler') {
      console.log(data.eulerVariant);
      // @ts-expect-error - ddimEta doesn't exist on euler branch
      console.log(data.ddimEta);
    }

    if (data.sampler === 'ddim') {
      console.log(data.ddimEta);
      // @ts-expect-error - eulerVariant doesn't exist on ddim branch
      console.log(data.eulerVariant);
    }
  }
}

// =============================================================================
// Test: Transformer with Discriminated Type
// =============================================================================

interface TransformerBuilder<TInput> {
  /** Transform data based on discriminated type */
  transform<TOutput>(fn: (data: TInput) => TOutput): { transform: (data: TInput) => TOutput };
}

function withTransformer<TControls extends Record<string, ControlDef>, TUnion>(
  builder: FormBuilder<TControls, TUnion>
): FormBuilder<TControls, TUnion> & TransformerBuilder<TUnion> {
  return {
    ...builder,
    transform(fn) {
      return { transform: fn };
    },
  };
}

// Test transformer
const formWithTransformer = withTransformer(generationForm);

const transformer = formWithTransformer.transform((data) => {
  // TypeScript knows `data` is the discriminated union
  if (data.baseModel === 'Flux') {
    return {
      type: 'flux' as const,
      prompt: data.prompt,
      params: { guidance: data.guidance },
    };
  }
  if (data.baseModel === 'SD1') {
    return {
      type: 'sd1' as const,
      prompt: data.prompt,
      params: { cfg: data.cfgScale },
    };
  }
  // SDXL
  return {
    type: 'sdxl' as const,
    prompt: data.prompt,
    params: { cfg: data.cfgScale, useRefiner: data.refiner },
  };
});

// The transformer output type should be inferred
type TransformerOutput = ReturnType<(typeof transformer)['transform']>;

// =============================================================================
// Nested Discriminators (Advanced)
// =============================================================================

// For truly nested discriminators, we need recursive type inference
// This is more complex but achievable

interface NestedFormBuilder<TBase, TDiscriminated = TBase> {
  /** Add a discriminator that branches based on a field value */
  discriminate<TKey extends keyof TBase & string, TBranches extends Record<string, FormBuilder<any, any>>>(
    key: TKey,
    branches: TBranches
  ): NestedFormBuilder<
    TBase,
    {
      [BranchKey in keyof TBranches]: Omit<TBase, TKey> &
        { [K in TKey]: BranchKey & string } &
        InferFormDataType<TBranches[BranchKey]>;
    }[keyof TBranches]
  >;

  /** The inferred type */
  _type: TDiscriminated;
}

// =============================================================================
// Summary
// =============================================================================

/**
 * This exploration shows that TypeScript CAN infer discriminated union types
 * from a compositional form builder. Key insights:
 *
 * 1. Use generic type parameters to track the accumulated type
 * 2. The `discriminate` method transforms the type into a union
 * 3. Each branch adds its controls to the union member
 * 4. The transformer receives the full discriminated union and can narrow it
 *
 * Challenges for nested discriminators:
 * - Need recursive type inference
 * - Type complexity grows exponentially with nesting depth
 * - May hit TypeScript's type instantiation limits
 *
 * Next steps:
 * - Implement runtime logic (control merging, rendering)
 * - Add layout/elements support
 * - Handle validation schema generation
 * - Consider how effects/handlers work with discriminated forms
 */

export { generationForm, nestedGenerationForm, formWithTransformer };

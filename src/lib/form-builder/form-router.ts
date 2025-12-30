/**
 * Form Router
 *
 * A generic form router that works on both client and server.
 * Types are inferred automatically from the form configuration.
 */

import type { FormSchema } from './types';

// =============================================================================
// Form Builder Interface
// =============================================================================

/**
 * Minimal interface for form builders.
 * Matches the shape returned by FormBuilder.getSchema().
 */
interface FormBuilderLike {
  getSchema: () => FormSchema;
}

// =============================================================================
// Type Helpers
// =============================================================================

/**
 * Extract the values type from a form builder using its $values phantom type.
 */
export type InferFormBuilderValues<T> = T extends { readonly $values: infer V }
  ? V
  : Record<string, unknown>;

// =============================================================================
// Form Route Definition
// =============================================================================

/**
 * Form route used internally and externally
 */
export interface FormRoute<TValues = Record<string, unknown>> {
  /** Unique key for this form route */
  key: string;
  /** The form builder instance */
  form: FormBuilderLike;
  /** Match function - returns true if this form should be active */
  match: (values: TValues) => boolean;
}

/**
 * Create a typed form route. The match function parameter types are inferred
 * from the form builder's $values type.
 *
 * @example
 * ```typescript
 * import { sd1Form } from './builders/sd1.builder';
 *
 * // baseModel, model, prompt, etc. are all typed!
 * const sd1Route = route('SD1', sd1Form, ({ baseModel }) => baseModel === 'SD1');
 * ```
 */
export function route<
  TForm extends { getSchema: () => FormSchema; readonly $values: Record<string, unknown> }
>(
  key: string,
  form: TForm,
  match: (values: InferFormBuilderValues<TForm>) => boolean
): FormRoute<InferFormBuilderValues<TForm>> {
  return { key, form, match };
}

// =============================================================================
// Form Router Configuration
// =============================================================================

export interface FormRouterConfig<
  TValues = Record<string, unknown>,
  TSelectorKeys extends keyof TValues = keyof TValues
> {
  /** Array of form routes with match functions */
  forms: readonly FormRoute<TValues>[];
  /** Keys that determine which form to render - all forms must have these controls */
  selectorKeys: readonly TSelectorKeys[];
  /** Default values for selector controls */
  defaultValues: Partial<TValues>;
}

// =============================================================================
// Form Router Interface
// =============================================================================

export interface FormRouter<TValues = Record<string, unknown>> {
  /** Get the form key that matches the given values */
  selectForm: (values: Partial<TValues>) => string | undefined;

  /** Get the schema for a specific form by key */
  getSchema: (formKey: string) => FormSchema | undefined;

  /** Get all form keys */
  getFormKeys: () => string[];

  /** Get the selector keys that determine which form to render */
  getSelectorKeys: () => readonly (keyof TValues)[];

  /** Get the default values */
  getDefaultValues: () => Partial<TValues>;

  /** Get all routes */
  getRoutes: () => readonly FormRoute<TValues>[];

  /** Client extension - add client-specific config */
  withClientConfig: (config: ClientConfig<TValues>) => ClientFormRouter<TValues>;
}

// =============================================================================
// Client Configuration
// =============================================================================

export interface DerivePropsConfig<TValues = Record<string, unknown>> {
  deps: (keyof TValues)[];
  compute: (values: Partial<TValues>) => Record<string, unknown>;
}

export interface EffectConfig<TValues = Record<string, unknown>> {
  deps: (keyof TValues)[];
  run: (values: Partial<TValues>, set: (key: keyof TValues, value: unknown) => void) => void;
}

export interface ClientConfig<TValues = Record<string, unknown>> {
  /** Global deriveProps - applied to all forms */
  globalDeriveProps?: Record<string, DerivePropsConfig<TValues>>;
  /** Global effects - applied to all forms */
  globalEffects?: EffectConfig<TValues>[];
  /** Form-specific deriveProps */
  formDeriveProps?: Record<string, Record<string, DerivePropsConfig<TValues>>>;
  /** Form-specific effects */
  formEffects?: Record<string, EffectConfig<TValues>[]>;
}

export interface ClientFormRouter<TValues = Record<string, unknown>> extends FormRouter<TValues> {
  /** Get merged deriveProps for a form */
  getDeriveProps: (formKey: string) => Record<string, DerivePropsConfig<TValues>>;
  /** Get merged effects for a form */
  getEffects: (formKey: string) => EffectConfig<TValues>[];
  /** Get the client config */
  getClientConfig: () => ClientConfig<TValues>;
}

// =============================================================================
// Implementation
// =============================================================================

/**
 * Create a form router with typed match functions.
 * Use the `route()` helper to create typed routes with inferred match function types.
 *
 * @example
 * ```typescript
 * import { sd1Form } from './builders/sd1.builder';
 * import { sdxlForm } from './builders/sdxl.builder';
 * import { fluxForm } from './builders/flux.builder';
 * import { route, createFormRouter } from '~/libs/form-builder';
 *
 * // Use route() helper for typed match functions
 * const router = createFormRouter({
 *   forms: [
 *     route('Flux', fluxForm, ({ baseModel }) => baseModel === 'Flux'),
 *     route('SDXL', sdxlForm, ({ baseModel }) => baseModel === 'SDXL'),
 *     route('SD1', sd1Form, ({ baseModel }) => baseModel === 'SD1'),
 *   ],
 *   selectorKeys: ['baseModel', 'baseModelType'], // Controls that trigger form switching
 *   defaultValues: { baseModel: 'SD1', baseModelType: 'image' },
 * });
 *
 * // Server usage
 * const formKey = router.selectForm(input);
 * const schema = router.getSchema(formKey);
 *
 * // Client usage - selectorKeys accessed via getSelectorKeys()
 * const selectorKeys = router.getSelectorKeys();
 * ```
 */
export function createFormRouter<TValues = Record<string, unknown>>(
  config: FormRouterConfig<TValues>
): FormRouter<TValues> {
  const { forms, selectorKeys, defaultValues } = config;

  // Build lookup map
  const formsByKey = new Map<string, FormBuilderLike>();
  for (const route of forms) {
    formsByKey.set(route.key, route.form);
  }

  const router: FormRouter<TValues> = {
    selectForm(values) {
      // Merge with defaults for matching
      const mergedValues = { ...defaultValues, ...values };

      // Find first matching form (order matters)
      for (const route of forms) {
        if (route.match(mergedValues as TValues)) {
          return route.key;
        }
      }

      return undefined;
    },

    getSchema(formKey) {
      const form = formsByKey.get(formKey);
      return form?.getSchema();
    },

    getFormKeys() {
      return forms.map((f) => f.key);
    },

    getSelectorKeys() {
      return selectorKeys;
    },

    getDefaultValues() {
      return defaultValues;
    },

    getRoutes() {
      return forms;
    },

    withClientConfig(clientConfig) {
      return createClientFormRouter(router, clientConfig);
    },
  };

  return router;
}

/**
 * Create a client form router with deriveProps and effects.
 */
function createClientFormRouter<TValues>(
  baseRouter: FormRouter<TValues>,
  clientConfig: ClientConfig<TValues>
): ClientFormRouter<TValues> {
  const {
    globalDeriveProps = {},
    globalEffects = [],
    formDeriveProps = {},
    formEffects = {},
  } = clientConfig;

  return {
    // Inherit base router methods
    ...baseRouter,

    getDeriveProps(formKey) {
      // Merge global + form-specific (form-specific takes precedence)
      return {
        ...globalDeriveProps,
        ...(formDeriveProps[formKey] ?? {}),
      };
    },

    getEffects(formKey) {
      // Concatenate global + form-specific
      return [...globalEffects, ...(formEffects[formKey] ?? [])];
    },

    getClientConfig() {
      return clientConfig;
    },

    // Re-expose withClientConfig that returns a new merged router
    withClientConfig(additionalConfig) {
      const mergedConfig: ClientConfig<TValues> = {
        globalDeriveProps: {
          ...globalDeriveProps,
          ...additionalConfig.globalDeriveProps,
        },
        globalEffects: [...globalEffects, ...(additionalConfig.globalEffects ?? [])],
        formDeriveProps: {
          ...formDeriveProps,
          ...additionalConfig.formDeriveProps,
        },
        formEffects: {
          ...formEffects,
          ...additionalConfig.formEffects,
        },
      };
      return createClientFormRouter(baseRouter, mergedConfig);
    },
  };
}

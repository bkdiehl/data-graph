/**
 * useFormRouter
 *
 * Generic React hook for managing form routing with a FormRouter.
 * Creates a new form state whenever the active form changes based on selector values.
 * Types are inferred automatically from the router.
 */

import { useCallback, useMemo, useRef, useState } from 'react';
import { createFormStore, type FormStore, type CreateFormStoreOptions } from './form-store';
import type { FormSchema } from './types';
import type { FormState } from './useFormBuilder';

// =============================================================================
// Form Router Interface
// =============================================================================

/**
 * Minimal interface for form builders.
 */
interface FormBuilderLike {
  getSchema: () => FormSchema;
}

/**
 * Form route definition.
 */
export interface FormRoute<TValues = Record<string, unknown>> {
  key: string;
  form: FormBuilderLike;
  match: (values: TValues) => boolean;
}

/**
 * Form router interface - the router passed to the hook.
 * TValues is inferred from the router's forms.
 */
export interface FormRouterLike<TValues = Record<string, unknown>> {
  selectForm: (values: Partial<TValues>) => string | undefined;
  getSchema: (formKey: string) => FormSchema | undefined;
  getFormKeys: () => string[];
  getSelectorKeys: () => readonly (keyof TValues)[];
  getDefaultValues: () => Partial<TValues>;
  getRoutes: () => readonly FormRoute<TValues>[];
}

/**
 * Helper type to extract the values type from a FormRouterLike.
 */
export type InferRouterValues<TRouter> = TRouter extends FormRouterLike<infer V>
  ? V
  : Record<string, unknown>;

// =============================================================================
// Storage Helpers
// =============================================================================

/**
 * Check if a group name is explicitly named (not auto-generated)
 */
function isNamedGroup(groupName: string): boolean {
  return !/^group_\d+$/.test(groupName);
}

/**
 * Load persisted selector values from localStorage.
 * Looks through all forms to find groups containing selector keys.
 */
function loadPersistedSelectors<TValues>(
  router: FormRouterLike<TValues>,
  selectorKeys: (keyof TValues)[],
  storageKey: string
): Partial<TValues> {
  if (typeof window === 'undefined') return {};

  const routes = router.getRoutes();
  const persisted: Partial<TValues> = {};

  for (const route of routes) {
    const schema = route.form.getSchema();
    for (const [groupName, controlKeys] of Object.entries(schema.controlGroups)) {
      if (!isNamedGroup(groupName)) continue;

      // Check if this group has any selectors
      const matchingSelectors = controlKeys.filter((k) =>
        selectorKeys.includes(k as keyof TValues)
      );
      if (matchingSelectors.length === 0) continue;

      const key = `${storageKey}:${groupName}`;
      try {
        const stored = localStorage.getItem(key);
        if (stored) {
          const parsed = JSON.parse(stored);
          for (const selectorKey of matchingSelectors) {
            if (selectorKey in parsed && !(selectorKey in persisted)) {
              (persisted as Record<string, unknown>)[selectorKey] = parsed[selectorKey];
            }
          }
        }
      } catch {
        // Ignore parsing errors
      }
    }
  }

  return persisted;
}

// =============================================================================
// Types
// =============================================================================

export interface UseFormRouterOptions<TRouter extends FormRouterLike<any>> {
  /** The form router instance */
  router: TRouter;
  /** Keys that determine which form to render - defaults to router.getSelectorKeys() */
  selectorKeys?: (keyof InferRouterValues<TRouter>)[];
  /** Fallback values when nothing else exists (lowest priority) */
  initialValues?: Partial<InferRouterValues<TRouter>>;
  /** Values that override localStorage (highest priority) */
  defaultValues?: Partial<InferRouterValues<TRouter>>;
  /** Key prefix for localStorage persistence */
  storageKey?: string;
  /** External context passed to effects, deriveProps, and schema functions (e.g., user limits) */
  context?: unknown;
}

export interface UseFormRouterReturn {
  /** The currently active form schema, or null if no match */
  activeForm: FormSchema | null;
  /** Key of the active form route */
  activeFormKey: string | undefined;
  /** The form state (store, schema, storageKey) - pass to FormBuilderProvider */
  formState: FormState;
  /** Direct access to the form store */
  store: FormStore | null;
}

// =============================================================================
// Hook
// =============================================================================

/**
 * Hook for managing form routing based on selector values.
 * Creates a new form state whenever the active form changes.
 * Types are inferred automatically from the router.
 *
 * @example
 * ```tsx
 * const router = createFormRouter({
 *   forms: [...],
 *   selectorKeys: ['formType'],
 *   defaultValues: { formType: 'default' },
 * });
 *
 * // selectorKeys are automatically read from the router
 * const { activeForm, formState, activeFormKey } = useFormRouter({
 *   router,
 *   storageKey: 'my-form',
 * });
 *
 * return (
 *   <FormBuilderProvider formState={formState}>
 *     <RenderElements elements={activeForm.schema} />
 *   </FormBuilderProvider>
 * );
 * ```
 */
export function useFormRouter<TRouter extends FormRouterLike<any>>({
  router,
  selectorKeys,
  initialValues = {} as Partial<InferRouterValues<TRouter>>,
  defaultValues,
  storageKey,
  context,
}: UseFormRouterOptions<TRouter>): UseFormRouterReturn {
  // Infer TValues from the router
  type TValues = InferRouterValues<TRouter>;

  // Cast router for internal use with inferred type
  const typedRouter = router as FormRouterLike<TValues>;

  // Get selector keys from router if not provided
  const resolvedSelectorKeys = selectorKeys ?? (typedRouter.getSelectorKeys() as (keyof TValues)[]);

  // Memoize stable references
  const stableInitialValues = useRef(initialValues).current;
  const stableDefaultValues = useRef(defaultValues).current;
  const stableSelectorKeys = useRef(resolvedSelectorKeys).current;

  // Track state: form key, schema, store
  const [state, setState] = useState<{
    formKey: string | undefined;
    schema: FormSchema | null;
    store: FormStore | null;
  }>(() => {
    // Load persisted selector values
    const persisted = storageKey
      ? loadPersistedSelectors(typedRouter, stableSelectorKeys, storageKey)
      : {};

    // Merge: initialValues < localStorage < defaultValues < router.defaultValues
    const routerDefaults = typedRouter.getDefaultValues();
    const mergedValues = {
      ...routerDefaults,
      ...stableInitialValues,
      ...persisted,
      ...stableDefaultValues,
    };

    // Find matching form
    const formKey = typedRouter.selectForm(mergedValues);
    const schema = formKey ? typedRouter.getSchema(formKey) ?? null : null;

    return {
      formKey,
      schema,
      store: null, // Will be created in effect
    };
  });

  // Track current form key to avoid unnecessary updates
  const activeFormKeyRef = useRef(state.formKey);
  activeFormKeyRef.current = state.formKey;

  // Function to create a new store with the beforeSetValue callback
  const createStoreWithCallback = useCallback(
    (schema: FormSchema, extraDefaults?: Record<string, unknown>): FormStore => {
      return createFormStore(schema, {
        initialValues: stableInitialValues as Record<string, unknown>,
        defaultValues: {
          ...(typedRouter.getDefaultValues() as Record<string, unknown>),
          ...(stableDefaultValues as Record<string, unknown>),
          ...extraDefaults,
        },
        storageKey,
        context,
        // Interrupt effects when a selectorKey changes and would trigger a form switch
        // This prevents effects from the old form running after a form switch is needed
        shouldInterruptEffects: (values) => {
          const newFormKey = typedRouter.selectForm(values as Partial<TValues>);
          return newFormKey !== activeFormKeyRef.current;
        },
        beforeSetValue: (key, value, computedValues) => {
          // Check if form should change based on new values
          const newFormKey = typedRouter.selectForm(computedValues as Partial<TValues>);
          const currentFormKey = activeFormKeyRef.current;

          if (newFormKey === currentFormKey) {
            // No form switch needed - let setValue proceed normally
            return true;
          }

          // Form switch needed - create new store with new schema
          const newSchema = newFormKey ? typedRouter.getSchema(newFormKey) : null;

          if (!newSchema) {
            setState({ formKey: newFormKey, schema: null, store: null });
            return false; // Abort current setValue
          }

          // Carry over selector values AND the key that triggered the switch
          // This ensures the new form has the correct trigger value (e.g., type='video')
          const carryOverValues: Record<string, unknown> = {
            [key]: value, // The key that triggered the form switch
          };
          for (const selectorKey of stableSelectorKeys) {
            const k = selectorKey as string;
            if (k in computedValues) {
              carryOverValues[k] = computedValues[k];
            }
          }

          const newStore = createStoreWithCallback(newSchema, carryOverValues);

          setState({ formKey: newFormKey, schema: newSchema, store: newStore });
          return false; // Abort current setValue - values are in the new store
        },
      });
    },
    [typedRouter, stableInitialValues, stableDefaultValues, storageKey, context]
  );

  // Initialize store on first render (can't do in useState because createStoreWithCallback isn't stable yet)
  if (state.store === null && state.schema !== null) {
    // Load persisted selector values for initial store
    const persisted = storageKey
      ? loadPersistedSelectors(typedRouter, stableSelectorKeys, storageKey)
      : {};

    const mergedValues = {
      ...(typedRouter.getDefaultValues() as Record<string, unknown>),
      ...(stableInitialValues as Record<string, unknown>),
      ...persisted,
      ...(stableDefaultValues as Record<string, unknown>),
    };

    const newStore = createStoreWithCallback(state.schema, mergedValues);

    // Update state synchronously to avoid flash
    state.store = newStore;
  }

  // Build formState object for FormBuilderProvider
  const formState: FormState = useMemo(
    () => ({
      store: state.store,
      schema: state.schema,
      storageKey,
    }),
    [state.store, state.schema, storageKey]
  );

  return {
    activeForm: state.schema,
    activeFormKey: state.formKey,
    formState,
    store: state.store,
  };
}

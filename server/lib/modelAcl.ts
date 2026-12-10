import type {
  AccessibleModelEntry,
  FunctionRecord,
  ModelParameters,
  ModelProfileRecord,
  ProviderRecord,
  PublicUser,
} from '../types.ts';

/**
 * Determines whether a user has permission to access a specific model ID or custom model profile.
 * - Admins have full access to all enabled models.
 * - Non-admin users ONLY have access to models explicitly assigned in `user.allowedModelIds`
 *   OR custom model profiles where `accessControl === 'public'` or `user.id` is in `allowedUserIds`.
 */
export function canUserAccessModel(params: {
  user: Pick<PublicUser, 'id' | 'role' | 'allowedModelIds'>;
  modelId: string;
  profile?: ModelProfileRecord | null;
}): boolean {
  if (params.user.role === 'admin') return true;

  if (params.profile) {
    if (!params.profile.enabled) return false;
    if (params.profile.accessControl === 'public') return true;
    if (params.profile.allowedUserIds.includes(params.user.id)) return true;
    if (params.user.allowedModelIds.includes(params.profile.id)) return true;
    return false;
  }

  return params.user.allowedModelIds.includes(params.modelId);
}

/**
 * Computes the complete catalog of models, mapped custom profiles, and Python Pipe functions visible to a specific user.
 */
export function buildAccessibleModelsCatalog(params: {
  user: Pick<PublicUser, 'id' | 'role' | 'allowedModelIds'>;
  providers: ProviderRecord[];
  profiles: ModelProfileRecord[];
  pipeFunctions?: FunctionRecord[];
}): AccessibleModelEntry[] {
  const enabledProviders = params.providers.filter((p) => p.enabled);
  const providerById = new Map(enabledProviders.map((p) => [p.id, p]));
  const result: AccessibleModelEntry[] = [];

  // 1. Mapped Custom Model Profiles first (with Knowledge + Tools + Skills + Params mappings)
  for (const profile of params.profiles) {
    if (!profile.enabled) continue;
    const provider = providerById.get(profile.providerId);
    if (!provider) continue;
    if (!canUserAccessModel({ user: params.user, modelId: profile.id, profile })) {
      continue;
    }
    result.push({
      id: profile.id,
      name: profile.name,
      description: profile.description,
      providerId: provider.id,
      providerName: provider.name,
      providerType: provider.type,
      baseModelId: profile.baseModelId,
      isProfile: true,
      systemPrompt: profile.systemPrompt,
      knowledgeIds: profile.knowledgeIds,
      toolIds: profile.toolIds,
      skillIds: profile.skillIds || [],
      modelParams: profile.modelParams || {},
      accessControl: profile.accessControl,
    });
  }

  // 2. Enabled OpenWebUI Python Pipe Functions as selectable virtual models
  for (const fn of params.pipeFunctions || []) {
    if (!fn.enabled || fn.type !== 'pipe') continue;
    const pipeModelId = `pipe:${fn.slug}`;
    if (
      params.user.role !== 'admin' &&
      !fn.isGlobal &&
      !params.user.allowedModelIds.includes(pipeModelId)
    ) {
      continue;
    }
    result.push({
      id: pipeModelId,
      name: `${fn.name} (Pipe)`,
      description: fn.description || 'OpenWebUI Python Pipe function',
      providerId: 'pipe-function',
      providerName: 'Python Pipe',
      providerType: 'pipe-function',
      baseModelId: pipeModelId,
      isProfile: false,
      isPipeFunction: true,
      functionId: fn.id,
      knowledgeIds: [],
      toolIds: [],
      skillIds: [],
      modelParams: {},
    });
  }

  // 3. Raw Base Provider Models (filtered by per-user ACL for non-admins)
  for (const provider of enabledProviders) {
    for (const modelId of provider.models) {
      if (!canUserAccessModel({ user: params.user, modelId })) continue;
      result.push({
        id: modelId,
        name: modelId,
        description: `${provider.name} (${provider.type})`,
        providerId: provider.id,
        providerName: provider.name,
        providerType: provider.type,
        baseModelId: modelId,
        isProfile: false,
        knowledgeIds: [],
        toolIds: [],
        skillIds: [],
        modelParams: {},
      });
    }
  }

  return result;
}

/**
 * Merges a mapped Model Profile's bound Knowledge Collections, Tools, Skills, Model Parameters, and System Prompt
 * with any explicit chat-level selections.
 */
export function mergeMappedProfileConfig(params: {
  profile: ModelProfileRecord | null;
  chatCollectionIds: string[];
  chatToolIds: string[];
  chatSystemPrompt: string;
  chatSkillIds?: string[];
  chatModelParams?: ModelParameters;
}): {
  collectionIds: string[];
  toolIds: string[];
  skillIds: string[];
  modelParams: ModelParameters;
  systemPrompt: string;
} {
  const chatSkills = params.chatSkillIds || [];
  const chatParams = params.chatModelParams || {};

  if (!params.profile) {
    return {
      collectionIds: params.chatCollectionIds,
      toolIds: params.chatToolIds,
      skillIds: chatSkills,
      modelParams: chatParams,
      systemPrompt: params.chatSystemPrompt,
    };
  }

  const collectionIds = Array.from(
    new Set([...params.profile.knowledgeIds, ...params.chatCollectionIds])
  );
  const toolIds = Array.from(new Set([...params.profile.toolIds, ...params.chatToolIds]));
  const skillIds = Array.from(new Set([...(params.profile.skillIds || []), ...chatSkills]));

  // Chat-level explicit parameters override profile defaults
  const profileParams = params.profile.modelParams || {};
  const modelParams: ModelParameters = {
    ...profileParams,
    ...Object.fromEntries(
      Object.entries(chatParams).filter(([, v]) => v !== undefined)
    ),
    customParams: {
      ...(profileParams.customParams || {}),
      ...(chatParams.customParams || {}),
    },
  };
  if (modelParams.customParams && Object.keys(modelParams.customParams).length === 0) {
    delete modelParams.customParams;
  }

  const systemPrompt = [params.profile.systemPrompt.trim(), params.chatSystemPrompt.trim()]
    .filter(Boolean)
    .join('\n\n');

  return { collectionIds, toolIds, skillIds, modelParams, systemPrompt };
}

/**
 * Resolves chat runtime configuration strictly from the assigned Model Profile (if any),
 * preventing ad-hoc Knowledge, Tool, or Skill selection from the Chat screen.
 */
export function resolveLockedChatConfig(params: {
  profile: ModelProfileRecord | null;
  chatSystemPrompt?: string;
  chatModelParams?: ModelParameters;
}): {
  collectionIds: string[];
  toolIds: string[];
  skillIds: string[];
  modelParams: ModelParameters;
  systemPrompt: string;
} {
  const chatParams = params.chatModelParams || {};
  const chatSys = (params.chatSystemPrompt || '').trim();

  if (!params.profile) {
    return {
      collectionIds: [],
      toolIds: [],
      skillIds: [],
      modelParams: chatParams,
      systemPrompt: chatSys,
    };
  }

  const profileParams = params.profile.modelParams || {};
  const modelParams: ModelParameters = {
    ...profileParams,
    ...Object.fromEntries(
      Object.entries(chatParams).filter(([, v]) => v !== undefined)
    ),
    customParams: {
      ...(profileParams.customParams || {}),
      ...(chatParams.customParams || {}),
    },
  };
  if (modelParams.customParams && Object.keys(modelParams.customParams).length === 0) {
    delete modelParams.customParams;
  }

  const systemPrompt = [params.profile.systemPrompt.trim(), chatSys]
    .filter(Boolean)
    .join('\n\n');

  return {
    collectionIds: [...params.profile.knowledgeIds],
    toolIds: [...params.profile.toolIds],
    skillIds: [...(params.profile.skillIds || [])],
    modelParams,
    systemPrompt,
  };
}

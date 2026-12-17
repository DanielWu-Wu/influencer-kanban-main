'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Influencer,
  EmailTemplate,
  FollowUpReminder,
  EmailRecord,
  Collaboration,
  TodoItem,
  CalendarEvent,
  GmailSettings,
  GmailThread,
  EmailTranslation,
  EmailDraftSuggestion,
  EmailDraft,
  Product,
} from './types';
import type { PromptTemplate, PromptType } from './ai-prompts';
import type { FeishuFieldMapping } from './feishu-mapping';
import type { RecordAssistantSettings } from './record-assistant';
import type { EmailSignatureScope } from './email-content';
import { getSupabaseBrowserClient } from './supabase/client';
import { formatLocalDateKey, parseLocalDateKey } from './local-date';
import { assertMailReminderCanRestore, saveMailReminderInTodos, type MailReminderDraft } from './mail-reminders';
import { toast } from 'sonner';
import { BUILT_IN_AI_REPLY_TEMPLATES, mergeBuiltInAIReplyTemplates } from './ai-reply-templates';
import { useUserDataStore } from '@/components/user-data-provider';
import { USER_DATA_KEYS, type UserDataKey } from '@/lib/account-data-keys';
import { upsertEmailTranslation } from '@/lib/email-translations';

export const STORAGE_KEYS = {
  INFLUENCERS: 'influencer-board-influencers',
  TEMPLATES: 'influencer-board-templates',
  REMINDERS: 'influencer-board-reminders',
  EMAILS: 'influencer-board-emails',
  COLLABORATIONS: 'influencer-board-collaborations',
  TODOS: 'influencer-board-todos',
  CALENDAR_EVENTS: 'influencer-board-calendar-events',
  PRODUCTS: 'influencer-board-products',
  SETTINGS: 'influencer-board-settings',
};

export const PRODUCTS_UPDATED_EVENT = 'products-updated';
export const PRODUCTS_CLOUD_UPDATED_EVENT = 'products-cloud-updated';

function notifyProductsUpdated(products: Product[]): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<Product[]>(PRODUCTS_UPDATED_EVENT, { detail: products }));
}

function notifyCloudProductsUpdated(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(PRODUCTS_CLOUD_UPDATED_EVENT));
}

export interface AppSettings {
  feishuUrl?: string;
  feishuFieldMapping?: FeishuFieldMapping;
  feishuProspectingUrl?: string;
  feishuProspectingFieldMapping?: FeishuFieldMapping;
  feishuCooperationUrl?: string;
  feishuCooperationFieldMapping?: FeishuFieldMapping;
  recordAssistantSettings?: RecordAssistantSettings;
  brandName?: string;
  senderName?: string;
  emailSignature?: string;
  emailSignatureScope?: EmailSignatureScope;
  emailSendDelaySeconds?: number;
  gmailClientId?: string;
  gmailClientSecret?: string;
  translatePrompt?: string;
  aiEmailPrompt?: string;
  aiAnalysisPrompt?: string;
  aiCooperationIdeaPrompt?: string;
  aiDraftPrompt?: string;
  aiOutreachPrompt?: string;
  aiOutreachFollowUp1Prompt?: string;
  aiOutreachFollowUp2Prompt?: string;
  aiLogisticsNoticePrompt?: string;
  aiDiscountNoticePrompt?: string;
  promptTemplates?: PromptTemplate[];
  selectedPromptTemplates?: Partial<Record<PromptType, string>>;
  modelProvider?: 'builtin' | 'custom';
  aiProviderPreset?: 'deepseek' | 'openai' | 'custom';
  customApiUrl?: string;
  customApiKey?: string;
  customApiKeyConfigured?: boolean;
  customModelName?: string;
  customApiVerifiedAt?: string;
  customApiVerifiedUrl?: string;
  customApiVerifiedModel?: string;
  youtubeApiKey?: string;
  youtubeApiKeyConfigured?: boolean;
  youtubeDefaultRegion?: string;
  youtubeDefaultLanguage?: string;
  youtubeSearchKeywords?: string;
  youtubeMaxSearchResults?: number;
  youtubeMinSubscribers?: string;
  youtubeAutoEnrichEnabled?: boolean;
  gmailSettings?: GmailSettings;
}

export const generateId = () =>
  `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;

const DEFAULT_TEMPLATES: EmailTemplate[] = [
  ...BUILT_IN_AI_REPLY_TEMPLATES,
  {
    id: 'template-cold-youtube',
    name: '\u4e2a\u6027\u5316 YouTube \u51b7\u5f00\u53d1\u4fe1',
    type: 'cold',
    subject: 'Collaboration opportunity - {brandName} x {channelName}',
    content: `Hi {creatorName},

I am {senderName} from {brandName}. I came across your YouTube channel, {channelName}, and really liked how you cover {channelTopic}. Your audience feels highly relevant to our product, especially because {personalizedReason}.

We are looking for YouTube creators to collaborate with on {productName}. I think it could be a natural fit for your viewers, and we would be happy to discuss a review, sponsored integration, or another format that works best for your channel.

Would you be open to sharing your collaboration options and rates?

Best regards,
{senderName}`,
    variables: [
      'brandName',
      'channelName',
      'creatorName',
      'senderName',
      'channelTopic',
      'personalizedReason',
      'productName',
    ],
    isDefault: true,
  },
  {
    id: 'template-follow-up-1',
    name: '\u9996\u6b21\u8ddf\u8fdb\u90ae\u4ef6',
    type: 'follow_up_1',
    subject: 'Re: Collaboration opportunity - {brandName} x {channelName}',
    content: `Hi {creatorName},

Just following up on my previous email about a possible collaboration with {brandName}.

I would be happy to share more product details or discuss a format that fits your YouTube channel. Please let me know if this is something you would be open to exploring.

Best regards,
{senderName}`,
    variables: ['brandName', 'channelName', 'creatorName', 'senderName'],
    isDefault: true,
  },
  {
    id: 'template-negotiation',
    name: '\u62a5\u4ef7\u8c08\u5224\u56de\u590d',
    type: 'inquiry',
    subject: 'Re: Collaboration details',
    content: `Hi {creatorName},

Thank you for sharing the details and your rate.

The collaboration sounds interesting to us. Our current budget for this campaign is {targetBudget}. Would you be open to working within this range, or considering a product review format with a smaller sponsorship fee?

We are flexible on the content format and would like to find a plan that works for both sides.

Best regards,
{senderName}`,
    variables: ['creatorName', 'targetBudget', 'senderName'],
    isDefault: true,
  },
  {
    id: 'template-sample-follow-up',
    name: '\u5bc4\u6837\u540e\u8ddf\u8fdb',
    type: 'care',
    subject: 'Checking in about the sample delivery',
    content: `Hi {creatorName},

I wanted to check whether the sample has arrived safely.

When convenient, could you also let me know your estimated filming or publishing schedule? If you need any product information, images, or talking points, I would be happy to prepare them for you.

Best regards,
{senderName}`,
    variables: ['creatorName', 'senderName'],
    isDefault: true,
  },
  {
    id: 'template-thank-you',
    name: '\u53d1\u5e03\u540e\u611f\u8c22\u90ae\u4ef6',
    type: 'thank',
    subject: 'Thank you for the great video',
    content: `Hi {creatorName},

Thank you so much for publishing the video. We really appreciate the time and care you put into the content.

We will keep an eye on the performance and feedback from your audience. It would be great to stay in touch for future collaboration opportunities as well.

Best regards,
{senderName}`,
    variables: ['creatorName', 'senderName'],
    isDefault: true,
  },
];

function useCloudUserData<T>(key: UserDataKey, defaultValue: T) {
  const { data, loading, error, save: saveStoreValue, update: updateStoreValue } = useUserDataStore();
  const [initialDefaultValue] = useState(defaultValue);
  const hasValue = Object.prototype.hasOwnProperty.call(data, key);
  const value = hasValue ? data[key] as T : initialDefaultValue;
  const save = useCallback((next: T) => saveStoreValue(key, next), [key, saveStoreValue]);
  const update = useCallback((updater: (current: T) => T) => {
    updateStoreValue(key, (current) => updater((current === undefined ? initialDefaultValue : current) as T));
  }, [initialDefaultValue, key, updateStoreValue]);
  return { value, save, update, loading, error };
}

function getCloudSafeSettings(settings: AppSettings) {
  const safeSettings = { ...settings };
  delete safeSettings.customApiKey;
  delete safeSettings.customApiKeyConfigured;
  delete safeSettings.gmailClientSecret;
  delete safeSettings.youtubeApiKey;
  return safeSettings;
}

const settingsWriteQueues = new Map<string, Promise<void>>();

async function syncSettingsToCloud(settings: AppSettings) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error('Supabase 尚未连接，设置未保存。');
  const { data: authData } = await supabase.auth.getUser();
  const ownerId = authData.user?.id;
  if (!ownerId) throw new Error('当前账号未登录，设置未保存。');

  const previous = settingsWriteQueues.get(ownerId) || Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      const { data: currentAuthData } = await supabase.auth.getUser();
      if (currentAuthData.user?.id !== ownerId) {
        throw new Error('账号已经切换，本次设置未保存。');
      }
      const { error } = await supabase.from('app_settings').upsert({
        user_id: ownerId,
        data: getCloudSafeSettings(settings),
        updated_at: new Date().toISOString(),
      });
      if (error) throw new Error(error.message || '云端设置保存失败。');
    })
    .finally(() => {
      if (settingsWriteQueues.get(ownerId) === next) settingsWriteQueues.delete(ownerId);
    });
  settingsWriteQueues.set(ownerId, next);
  return next;
}

export type SettingsContextValue = {
  settings: AppSettings;
  updateSettings: (updates: Partial<AppSettings>) => void;
  saveSettings: (updates: Partial<AppSettings>) => Promise<void>;
  loading: boolean;
  error: string | null;
};

export const SettingsContext = createContext<SettingsContextValue | null>(null);

export function useSettingsProviderValue() {
  const [settings, setSettings] = useState<AppSettings>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const settingsRef = useRef<AppSettings>({});
  const settingsReadyRef = useRef(false);

  useEffect(() => {
    let active = true;

    const loadCloudSettings = async () => {
      const supabase = getSupabaseBrowserClient();
      if (!supabase) {
        if (active) setLoading(false);
        return;
      }

      const { data: authData } = await supabase.auth.getUser();
      if (!authData.user) {
        if (active) setLoading(false);
        return;
      }

      const [settingsResult, secretStatus, youtubeSecretStatus] = await Promise.all([
        supabase
          .from('app_settings')
          .select('data')
          .eq('user_id', authData.user.id)
          .maybeSingle(),
        fetch('/api/secrets/ai-key', { cache: 'no-store' })
          .then((response) => response.ok ? response.json() : null)
          .catch(() => null),
        fetch('/api/secrets/youtube-key', { cache: 'no-store' })
          .then((response) => response.ok ? response.json() : null)
          .catch(() => null),
      ]);
      if (settingsResult.error) {
        throw new Error(settingsResult.error.message || '云端设置读取失败。');
      }

      const cloudSettings =
        settingsResult.data?.data && typeof settingsResult.data.data === 'object'
          ? settingsResult.data.data as AppSettings
          : null;
      const nextSettings = {
        ...(cloudSettings || {}),
        customApiKeyConfigured: Boolean(secretStatus?.configured),
        youtubeApiKeyConfigured: Boolean(youtubeSecretStatus?.configured),
      };
      if (!active) return;
      settingsRef.current = nextSettings;
      settingsReadyRef.current = true;
      setError(null);
      setSettings(nextSettings);
      setLoading(false);
    };

    void loadCloudSettings().catch((loadError) => {
      if (!active) return;
      console.error('云端设置读取失败:', loadError);
      setError(loadError instanceof Error ? loadError.message : '云端设置读取失败。');
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const publishSettings = useCallback((next: AppSettings) => {
    settingsRef.current = next;
    setSettings(next);
  }, []);

  const updateSettings = useCallback((updates: Partial<AppSettings>) => {
    if (!settingsReadyRef.current) {
      console.error('云端设置尚未读取完成，本次设置未保存。');
      return;
    }
    const next = { ...settingsRef.current, ...updates };
    publishSettings(next);
    void syncSettingsToCloud(next).catch((saveError) => {
      console.error('云端设置保存失败:', saveError);
    });
  }, [publishSettings]);

  const saveSettings = useCallback(async (updates: Partial<AppSettings>) => {
    if (!settingsReadyRef.current) {
      throw new Error('云端设置尚未读取完成，请稍后重试。');
    }
    const previous = settingsRef.current;
    const next = { ...previous, ...updates };
    publishSettings(next);
    try {
      await syncSettingsToCloud(next);
    } catch (saveError) {
      const current = settingsRef.current;
      const rollback = { ...current };
      for (const key of Object.keys(updates) as Array<keyof AppSettings>) {
        if (current[key] === next[key]) {
          (rollback as Record<keyof AppSettings, AppSettings[keyof AppSettings]>)[key] = previous[key];
        }
      }
      publishSettings(rollback);
      throw saveError;
    }
  }, [publishSettings]);

  const value = useMemo<SettingsContextValue>(() => ({
    settings,
    updateSettings,
    saveSettings,
    loading,
    error,
  }), [error, loading, saveSettings, settings, updateSettings]);

  return value;
}

export function useSettings() {
  const context = useContext(SettingsContext);
  if (!context) throw new Error('useSettings 必须在 SettingsProvider 中使用。');
  return context;
}

export function useInfluencers() {
  const { value: influencers, save: saveCloudInfluencers, loading } = useCloudUserData<Influencer[]>(USER_DATA_KEYS.INFLUENCERS, []);

  const saveInfluencers = useCallback((newData: Influencer[]) => {
    saveCloudInfluencers(newData);
  }, [saveCloudInfluencers]);

  const addInfluencer = useCallback(
    (influencer: Omit<Influencer, 'id' | 'createdAt' | 'updatedAt'>) => {
      const now = new Date().toISOString();
      const newInfluencer: Influencer = {
        ...influencer,
        id: generateId(),
        createdAt: now,
        updatedAt: now,
      };
      saveInfluencers([...influencers, newInfluencer]);
      return newInfluencer;
    },
    [influencers, saveInfluencers],
  );

  const updateInfluencer = useCallback(
    (id: string, updates: Partial<Influencer>) => {
      saveInfluencers(
        influencers.map((item) =>
          item.id === id
            ? { ...item, ...updates, updatedAt: new Date().toISOString() }
            : item,
        ),
      );
    },
    [influencers, saveInfluencers],
  );

  const deleteInfluencer = useCallback(
    (id: string) => {
      saveInfluencers(influencers.filter((item) => item.id !== id));
    },
    [influencers, saveInfluencers],
  );

  const updateStatus = useCallback(
    (id: string, status: Influencer['status']) => {
      updateInfluencer(id, { status });
    },
    [updateInfluencer],
  );

  const batchUpdateStatus = useCallback(
    (ids: string[], status: Influencer['status']) => {
      saveInfluencers(
        influencers.map((item) =>
          ids.includes(item.id)
            ? { ...item, status, updatedAt: new Date().toISOString() }
            : item,
        ),
      );
    },
    [influencers, saveInfluencers],
  );

  return {
    influencers,
    loading,
    addInfluencer,
    updateInfluencer,
    deleteInfluencer,
    updateStatus,
    batchUpdateStatus,
  };
}

export function useProducts() {
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const handleProductsUpdated = (event: Event) => {
      setProducts((event as CustomEvent<Product[]>).detail);
    };

    window.addEventListener(PRODUCTS_UPDATED_EVENT, handleProductsUpdated);

    const loadCloudProducts = async () => {
      const supabase = getSupabaseBrowserClient();
      if (!supabase) {
        setLoading(false);
        return;
      }
      const { data: authData } = await supabase.auth.getUser();
      if (!authData.user) {
        setLoading(false);
        return;
      }

      const { data, error } = await supabase
        .from('products')
        .select('*')
        .eq('user_id', authData.user.id)
        .order('updated_at', { ascending: false });
      if (error) {
        console.error('云端产品读取失败:', error);
      } else {
        const cloudProducts: Product[] = (data || []).map((row) => ({
          id: row.id,
          name: row.name,
          model: row.model || '',
          productUrl: row.product_url || '',
          sellingPoints: row.selling_points || '',
          technicalSpecifications: row.technical_specifications || '',
          imageAndResourceLinks: row.image_and_resource_links || '',
          notes: row.notes || '',
          status: row.status,
          marketProfiles: Array.isArray(row.market_profiles) ? row.market_profiles : [],
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }));
        setProducts(cloudProducts);
        notifyProductsUpdated(cloudProducts);
      }
      setLoading(false);
    };

    void loadCloudProducts();
    return () => {
      window.removeEventListener(PRODUCTS_UPDATED_EVENT, handleProductsUpdated);
    };
  }, []);

  const saveProductToCloud = useCallback(async (product: Product) => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    const { data: authData } = await supabase.auth.getUser();
    if (!authData.user) return;

    const { error } = await supabase.from('products').upsert({
      id: product.id,
      user_id: authData.user.id,
      name: product.name,
      model: product.model,
      product_url: product.productUrl,
      selling_points: product.sellingPoints,
      technical_specifications: product.technicalSpecifications,
      image_and_resource_links: product.imageAndResourceLinks,
      notes: product.notes,
      status: product.status,
      market_profiles: product.marketProfiles,
      created_at: product.createdAt,
      updated_at: product.updatedAt,
    });
    if (error) {
      console.error('云端产品保存失败:', error);
    } else {
      notifyCloudProductsUpdated();
    }
  }, []);

  const saveProducts = useCallback((newData: Product[]) => {
    setProducts(newData);
    notifyProductsUpdated(newData);
  }, []);

  const addProduct = useCallback(
    (product: Omit<Product, 'id' | 'createdAt' | 'updatedAt'>) => {
      const now = new Date().toISOString();
      const newProduct: Product = {
        ...product,
        id: generateId(),
        createdAt: now,
        updatedAt: now,
      };
      saveProducts([...products, newProduct]);
      void saveProductToCloud(newProduct);
      return newProduct;
    },
    [products, saveProducts, saveProductToCloud],
  );

  const updateProduct = useCallback(
    (id: string, updates: Partial<Product>) => {
      const nextProducts = products.map((product) =>
          product.id === id
            ? { ...product, ...updates, updatedAt: new Date().toISOString() }
            : product,
        );
      saveProducts(nextProducts);
      const updatedProduct = nextProducts.find((product) => product.id === id);
      if (updatedProduct) void saveProductToCloud(updatedProduct);
    },
    [products, saveProducts, saveProductToCloud],
  );

  const deleteProduct = useCallback(
    (id: string) => {
      saveProducts(products.filter((product) => product.id !== id));
      const supabase = getSupabaseBrowserClient();
      if (supabase) {
        void supabase.auth.getUser().then(({ data: authData }) => {
          if (!authData.user) return null;
          return supabase
            .from('products')
            .delete()
            .eq('id', id)
            .eq('user_id', authData.user.id);
        }).then((result) => {
          if (!result) return;
          const error = result.error;
          if (error) {
            console.error('云端产品删除失败:', error);
          } else {
            notifyCloudProductsUpdated();
          }
        });
      }
    },
    [products, saveProducts],
  );

  return { products, loading, addProduct, updateProduct, deleteProduct };
}

export function useEmailTemplates() {
  const { value: storedTemplates, save: saveCloudTemplates, loading } = useCloudUserData<EmailTemplate[]>(USER_DATA_KEYS.TEMPLATES, DEFAULT_TEMPLATES);
  const templates = useMemo(
    () => mergeBuiltInAIReplyTemplates(storedTemplates),
    [storedTemplates],
  );

  const saveTemplates = useCallback((newData: EmailTemplate[]) => {
    saveCloudTemplates(newData);
  }, [saveCloudTemplates]);

  const addTemplate = useCallback(
    (template: Omit<EmailTemplate, 'id'>) => {
      const newTemplate: EmailTemplate = { ...template, id: generateId() };
      saveTemplates([...storedTemplates, newTemplate]);
      return newTemplate;
    },
    [storedTemplates, saveTemplates],
  );

  const updateTemplate = useCallback(
    (id: string, updates: Partial<EmailTemplate>) => {
      saveTemplates(storedTemplates.map((template) => (template.id === id ? { ...template, ...updates } : template)));
    },
    [storedTemplates, saveTemplates],
  );

  const deleteTemplate = useCallback(
    (id: string) => {
      saveTemplates(storedTemplates.filter((template) => template.id !== id));
    },
    [storedTemplates, saveTemplates],
  );

  return { templates, loading, addTemplate, updateTemplate, deleteTemplate };
}

export function useReminders() {
  const { value: reminders, save: saveCloudReminders, loading } = useCloudUserData<FollowUpReminder[]>(USER_DATA_KEYS.REMINDERS, []);

  const saveReminders = useCallback((newData: FollowUpReminder[]) => {
    saveCloudReminders(newData);
  }, [saveCloudReminders]);

  const addReminder = useCallback(
    (reminder: Omit<FollowUpReminder, 'id'>) => {
      const newReminder: FollowUpReminder = { ...reminder, id: generateId() };
      saveReminders([...reminders, newReminder]);
      return newReminder;
    },
    [reminders, saveReminders],
  );

  const completeReminder = useCallback(
    (id: string) => {
      saveReminders(reminders.map((reminder) => (reminder.id === id ? { ...reminder, status: 'completed' } : reminder)));
    },
    [reminders, saveReminders],
  );

  const skipReminder = useCallback(
    (id: string, note?: string) => {
      saveReminders(
        reminders.map((reminder) =>
          reminder.id === id ? { ...reminder, status: 'skipped', note: note || '' } : reminder,
        ),
      );
    },
    [reminders, saveReminders],
  );

  const pendingReminders = reminders.filter((reminder) => reminder.status === 'pending');
  return { reminders, loading, pendingReminders, addReminder, completeReminder, skipReminder };
}

export function useEmailRecords() {
  const { value: emails, save: saveCloudEmails, loading } = useCloudUserData<EmailRecord[]>(USER_DATA_KEYS.EMAILS, []);

  const saveEmails = useCallback((newData: EmailRecord[]) => {
    saveCloudEmails(newData);
  }, [saveCloudEmails]);

  const addEmail = useCallback(
    (email: Omit<EmailRecord, 'id'>) => {
      const newEmail: EmailRecord = { ...email, id: generateId() };
      saveEmails([...emails, newEmail]);
      return newEmail;
    },
    [emails, saveEmails],
  );

  const getEmailsByInfluencer = useCallback(
    (influencerId: string) => emails.filter((email) => email.influencerId === influencerId),
    [emails],
  );

  return { emails, loading, addEmail, getEmailsByInfluencer };
}

export function useCollaborations() {
  const { value: collaborations, save: saveCloudCollaborations, loading } = useCloudUserData<Collaboration[]>(USER_DATA_KEYS.COLLABORATIONS, []);

  const saveCollaborations = useCallback((newData: Collaboration[]) => {
    saveCloudCollaborations(newData);
  }, [saveCloudCollaborations]);

  const addCollaboration = useCallback(
    (collaboration: Omit<Collaboration, 'id' | 'createdAt' | 'updatedAt'>) => {
      const now = new Date().toISOString();
      const newCollaboration: Collaboration = {
        ...collaboration,
        id: generateId(),
        createdAt: now,
        updatedAt: now,
      };
      saveCollaborations([...collaborations, newCollaboration]);
      return newCollaboration;
    },
    [collaborations, saveCollaborations],
  );

  const updateCollaboration = useCallback(
    (id: string, updates: Partial<Collaboration>) => {
      saveCollaborations(
        collaborations.map((item) =>
          item.id === id ? { ...item, ...updates, updatedAt: new Date().toISOString() } : item,
        ),
      );
    },
    [collaborations, saveCollaborations],
  );

  const getCollaborationByInfluencer = useCallback(
    (influencerId: string) => collaborations.find((item) => item.influencerId === influencerId),
    [collaborations],
  );

  return { collaborations, loading, addCollaboration, updateCollaboration, getCollaborationByInfluencer };
}

export function useTodos() {
  const { value: todos, update: updateCloudTodos, loading } = useCloudUserData<TodoItem[]>(USER_DATA_KEYS.TODOS, []);

  const addTodo = useCallback(
    (todo: Omit<TodoItem, 'id' | 'createdAt'>) => {
      const newTodo: TodoItem = { ...todo, id: generateId(), createdAt: new Date().toISOString() };
      updateCloudTodos((current) => [...current, newTodo]);
      return newTodo;
    },
    [updateCloudTodos],
  );

  const updateTodo = useCallback(
    (id: string, updates: Partial<TodoItem>) => {
      updateCloudTodos((current) => current.map((todo) => (todo.id === id ? { ...todo, ...updates } : todo)));
    },
    [updateCloudTodos],
  );

  const deleteTodo = useCallback(
    (id: string) => {
      const removed = todos.find(item => item.id === id);
      if (!removed) return;
      updateCloudTodos(current => current.filter(item => item.id !== id));
      toast.success('已移除待办', { duration: 10000, action: { label: '撤销', onClick: () => {
        updateCloudTodos(current => current.some(item => item.id === id) ? current : [...current, removed]);
      } } });
    },
    [todos, updateCloudTodos],
  );

  const toggleTodo = useCallback(
    (id: string) => {
      try {
        updateCloudTodos((current) => current.map((todo) => {
          if (todo.id !== id) return todo;
          assertMailReminderCanRestore(current, todo);
          const status = todo.status === 'completed' ? 'pending' : 'completed';
          return {
            ...todo,
            status,
            completedAt: status === 'completed' ? new Date().toISOString() : undefined,
          };
        }));
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '提醒恢复失败，请重试。');
      }
    },
    [updateCloudTodos],
  );

  const completeTodo = useCallback(
    (id: string) => {
      updateTodo(id, { status: 'completed', completedAt: new Date().toISOString() });
    },
    [updateTodo],
  );

  const saveMailReminder = useCallback((draft: MailReminderDraft, editingId?: string) => {
    const id = generateId();
    const now = new Date().toISOString();
    updateCloudTodos(current => saveMailReminderInTodos(current, draft, id, now, editingId));
  }, [updateCloudTodos]);

  const today = formatLocalDateKey();
  const todayTodos = todos.filter((todo) => todo.status !== 'completed' && (!todo.dueDate || todo.dueDate === today));
  const weekTodos = todos.filter((todo) => todo.status !== 'completed' && Boolean(todo.dueDate));

  return {
    todos,
    loading,
    todayTodos,
    weekTodos,
    addTodo,
    updateTodo,
    deleteTodo,
    toggleTodo,
    completeTodo,
    saveMailReminder,
  };
}

export function useCalendarEvents() {
  const { value: events, update: updateEvents, loading } = useCloudUserData<CalendarEvent[]>(USER_DATA_KEYS.CALENDAR_EVENTS, []);

  const addEvent = useCallback(
    (event: Omit<CalendarEvent, 'id'>) => {
      const newEvent: CalendarEvent = { ...event, id: generateId() };
      updateEvents(current => [...current, newEvent]);
      return newEvent;
    },
    [updateEvents],
  );

  const updateEvent = useCallback(
    (id: string, updates: Partial<CalendarEvent>) => {
      updateEvents(current => current.map(event => event.id === id ? { ...event, ...updates } : event));
    },
    [updateEvents],
  );

  const deleteEvent = useCallback(
    (id: string) => {
      const removed = events.find(item => item.id === id);
      if (!removed) return;
      updateEvents(current => current.filter(event => event.id !== id));
      toast.success('已移除日程', { duration: 10000, action: { label: '撤销', onClick: () => {
        updateEvents(current => current.some(item => item.id === id) ? current : [...current, removed]);
      } } });
    },
    [events, updateEvents],
  );

  const getEventsByDate = useCallback((date: string) => events.filter((event) => event.date === date), [events]);
  const getEventsByMonth = useCallback(
    (year: number, month: number) =>
      events.filter((event) => {
        const eventDate = parseLocalDateKey(event.date);
        return eventDate.getFullYear() === year && eventDate.getMonth() === month;
      }),
    [events],
  );

  return { events, loading, addEvent, updateEvent, deleteEvent, getEventsByDate, getEventsByMonth };
}

export { useGmailAuth } from '@/components/gmail-auth-provider';

export function useGmailSettings() {
  const defaultSettings: GmailSettings = {
    autoCheck: true,
    checkInterval: 5,
    notifyOnNewEmail: true,
    matchWithInfluencers: true,
  };
  const { settings: appSettings, updateSettings: updateAppSettings } = useSettings();
  const settings = appSettings.gmailSettings || defaultSettings;

  const updateSettings = useCallback(
    (updates: Partial<GmailSettings>) => {
      const next = { ...settings, ...updates };
      updateAppSettings({ gmailSettings: next });
    },
    [settings, updateAppSettings],
  );

  return { settings, updateSettings };
}

export function useGmailThreads() {
  const { value: threads, save: saveCloudThreads, loading } = useCloudUserData<GmailThread[]>(USER_DATA_KEYS.GMAIL_THREADS, []);

  const saveThreads = useCallback((newThreads: GmailThread[]) => {
    saveCloudThreads(newThreads);
  }, [saveCloudThreads]);

  const updateThread = useCallback(
    (thread: GmailThread) => {
      const existingIndex = threads.findIndex((item) => item.id === thread.id);
      if (existingIndex >= 0) {
        const next = [...threads];
        next[existingIndex] = thread;
        saveThreads(next);
      } else {
        saveThreads([thread, ...threads]);
      }
    },
    [threads, saveThreads],
  );

  const markAsRead = useCallback(
    (threadId: string) => {
      saveThreads(threads.map((thread) => (thread.id === threadId ? { ...thread, hasUnread: false } : thread)));
    },
    [threads, saveThreads],
  );

  const deleteThread = useCallback(
    (threadId: string) => {
      saveThreads(threads.filter((thread) => thread.id !== threadId));
    },
    [threads, saveThreads],
  );

  const unreadCount = threads.filter((thread) => thread.hasUnread).length;
  const recentThreads = threads;

  return { threads, loading, unreadCount, recentThreads, updateThread, markAsRead, deleteThread };
}

export function useEmailTranslations() {
  const { value: translations, update: updateTranslations } = useCloudUserData<EmailTranslation[]>(USER_DATA_KEYS.GMAIL_TRANSLATIONS, []);

  const addTranslation = useCallback(
    (translation: Omit<EmailTranslation, 'id' | 'createdAt'>) => {
      const newTranslation: EmailTranslation = {
        ...translation,
        id: generateId(),
        createdAt: new Date().toISOString(),
      };
      updateTranslations((current) => upsertEmailTranslation(current, newTranslation));
      return newTranslation;
    },
    [updateTranslations],
  );

  const getTranslation = useCallback(
    (messageId: string) => translations.find((translation) => translation.messageId === messageId),
    [translations],
  );

  return { translations, addTranslation, getTranslation };
}

export function useEmailAISuggestions() {
  const { value: suggestions, save: saveCloudSuggestions } = useCloudUserData<EmailDraftSuggestion[]>(USER_DATA_KEYS.GMAIL_AI_SUGGESTIONS, []);

  const saveSuggestions = useCallback((newSuggestions: EmailDraftSuggestion[]) => {
    saveCloudSuggestions(newSuggestions);
  }, [saveCloudSuggestions]);

  const addSuggestion = useCallback(
    (suggestion: Omit<EmailDraftSuggestion, 'id' | 'generatedAt'>) => {
      const newSuggestion: EmailDraftSuggestion = {
        ...suggestion,
        id: generateId(),
        generatedAt: new Date().toISOString(),
      };
      saveSuggestions([...suggestions, newSuggestion]);
      return newSuggestion;
    },
    [suggestions, saveSuggestions],
  );

  const approveSuggestion = useCallback(
    (id: string) => {
      saveSuggestions(
        suggestions.map((suggestion) =>
          suggestion.id === id ? { ...suggestion, status: 'approved' } : suggestion,
        ),
      );
    },
    [suggestions, saveSuggestions],
  );

  const rejectSuggestion = useCallback(
    (id: string) => {
      saveSuggestions(
        suggestions.map((suggestion) =>
          suggestion.id === id ? { ...suggestion, status: 'rejected' } : suggestion,
        ),
      );
    },
    [suggestions, saveSuggestions],
  );

  const pendingSuggestions = suggestions.filter((suggestion) => suggestion.status === 'pending');
  return { suggestions, pendingSuggestions, addSuggestion, approveSuggestion, rejectSuggestion };
}

export function useEmailDrafts() {
  const { value: drafts, save: saveCloudDrafts } = useCloudUserData<EmailDraft[]>(USER_DATA_KEYS.GMAIL_DRAFTS, []);

  const saveDrafts = useCallback((newDrafts: EmailDraft[]) => {
    saveCloudDrafts(newDrafts);
  }, [saveCloudDrafts]);

  const addDraft = useCallback(
    (draft: Omit<EmailDraft, 'id' | 'createdAt' | 'status'>) => {
      const newDraft: EmailDraft = {
        ...draft,
        id: generateId(),
        createdAt: new Date().toISOString(),
        status: 'draft',
      };
      saveDrafts([...drafts, newDraft]);
      return newDraft;
    },
    [drafts, saveDrafts],
  );

  const updateDraft = useCallback(
    (id: string, updates: Partial<EmailDraft>) => {
      saveDrafts(drafts.map((draft) => (draft.id === id ? { ...draft, ...updates } : draft)));
    },
    [drafts, saveDrafts],
  );

  const deleteDraft = useCallback(
    (id: string) => {
      saveDrafts(drafts.filter((draft) => draft.id !== id));
    },
    [drafts, saveDrafts],
  );

  const markAsSent = useCallback(
    (id: string) => {
      saveDrafts(drafts.map((draft) => (draft.id === id ? { ...draft, status: 'sent' } : draft)));
    },
    [drafts, saveDrafts],
  );

  const draftEmails = drafts.filter((draft) => draft.status === 'draft');
  return { drafts, draftEmails, addDraft, updateDraft, deleteDraft, markAsSent };
}

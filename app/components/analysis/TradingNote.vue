<script setup lang="ts">
import { useEditor, EditorContent } from '@tiptap/vue-3';
import StarterKit from '@tiptap/starter-kit';
import ImageResize from 'tiptap-extension-resize-image';
import type { TradingPlan } from '~/composables/useStockDataTransform';
import { formatPercent } from '~/utils/format';
import { imageFiles, noteImageSource } from '~/utils/noteImage';

// Props
const props = defineProps<{
  noteHtml?: string;
}>();

const toast = useToast();

// Trading plan inputs
const entryPrice = ref<number | null>(null);
const targetPrice = ref<number | null>(null);
const stopLoss = ref<number | null>(null);

// Collapse/expand state (default: collapsed)
const isTradingPlanExpanded = ref(false);
const isNotesExpanded = ref(false);

/** Insert images, shrunk, at a position (a drop) or else at the cursor */
const insertImages = async (files: File[], position?: number) => {
  if (files.length === 0) return;
  try {
    const sources = await Promise.all(files.map(noteImageSource));
    const chain = editor.value?.chain().focus();
    if (!chain) return;
    if (position !== undefined) chain.setTextSelection(position);
    for (const src of sources) chain.setImage({ src });
    chain.run();
  } catch (error) {
    toast.add({
      title: 'Không chèn được ảnh',
      description: error instanceof Error ? error.message : String(error),
      color: 'error',
    });
  }
};

// Tiptap editor
const editor = useEditor({
  content: props.noteHtml || '',
  extensions: [
    StarterKit.configure({
      heading: {
        levels: [2, 3],
      },
    }),
    ImageResize.configure({
      inline: true,
      allowBase64: true,
    }),
  ],
  // The note as the editor writes it is the one to compare edits with
  onCreate: ({ editor: created }) => markSaved(planWith(created.getHTML())),
  editorProps: {
    attributes: {
      class:
        'prose prose-sm dark:prose-invert max-w-none focus:outline-none min-h-[200px] p-4',
    },
    handlePaste: (_view, event) => {
      // Cells copied from Excel or Word also come as a picture: text wins there
      if (event.clipboardData?.getData('text/plain')) return false;
      const images = imageFiles(event.clipboardData?.files);
      if (images.length === 0) return false;
      insertImages(images);
      return true;
    },
    handleDrop: (view, event, _slice, moved) => {
      // Moving content inside the note
      if (moved) return false;
      const images = imageFiles(event.dataTransfer?.files);
      if (images.length === 0) return false;
      event.preventDefault();
      insertImages(images, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos);
      return true;
    },
  },
});

// "Chèn ảnh" button
const imagePicker = ref<HTMLInputElement | null>(null);
const pickImages = (event: Event) => {
  const input = event.target as HTMLInputElement;
  insertImages(imageFiles(input.files));
  // Picking the same file again still fires change
  input.value = '';
};

// The saved note, once loaded
watch(
  () => props.noteHtml,
  (newHtml) => {
    if (editor.value && newHtml && newHtml !== editor.value.getHTML()) {
      editor.value.commands.setContent(newHtml);
      markSaved();
    }
  },
);

// Calculator helpers
// Reward ÷ risk; only meaningful with the target above and the stop below the entry
const riskRewardRatio = computed(() => {
  if (!entryPrice.value || !targetPrice.value || !stopLoss.value) return null;
  const reward = targetPrice.value - entryPrice.value;
  const risk = entryPrice.value - stopLoss.value;
  if (risk <= 0 || reward <= 0) return null;
  return (reward / risk).toFixed(2);
});

/** Signed change from the entry price, e.g. 0.1 = +10% */
const changeFromEntry = (price: number | null) =>
  entryPrice.value && price ? (price - entryPrice.value) / entryPrice.value : null;
const targetChange = computed(() => changeFromEntry(targetPrice.value));
const stopChange = computed(() => changeFromEntry(stopLoss.value));

// Set values from parent
const setValues = (data: {
  entryPrice?: number | null;
  targetPrice?: number | null;
  stopLoss?: number | null;
}) => {
  if (data.entryPrice !== undefined) entryPrice.value = data.entryPrice;
  if (data.targetPrice !== undefined) targetPrice.value = data.targetPrice;
  if (data.stopLoss !== undefined) stopLoss.value = data.stopLoss;
  markSaved();
};

// A cleared number input holds '' (v-model.number keeps text it can't parse)
const priceOrNull = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

const planWith = (noteHtml: string): TradingPlan => ({
  noteHtml,
  entryPrice: priceOrNull(entryPrice.value),
  targetPrice: priceOrNull(targetPrice.value),
  stopLoss: priceOrNull(stopLoss.value),
});

// Get values for global save
const getTradingData = (): TradingPlan => planWith(editor.value?.getHTML() || '');

// The plan and note as loaded or last saved, to tell unsaved edits
let savedPlan = '';
/** After loading or saving: these values are the saved ones */
const markSaved = (plan: TradingPlan = getTradingData()) => {
  savedPlan = JSON.stringify(plan);
};
const hasChanges = () => !!editor.value && JSON.stringify(getTradingData()) !== savedPlan;

// Expose methods
defineExpose({ setValues, getTradingData, markSaved, hasChanges });

// Cleanup
onBeforeUnmount(() => {
  editor.value?.destroy();
});
</script>

<template>
  <div class="trading-note-container">
    <!-- Trading Plan Section -->
    <div class="trading-plan">
      <h3
        class="section-title cursor-pointer select-none hover:opacity-80 transition-opacity"
        @click="isTradingPlanExpanded = !isTradingPlanExpanded"
      >
        <UIcon name="i-lucide-target" class="mr-2" />
        Kế hoạch giao dịch
        <UIcon
          :name="
            isTradingPlanExpanded
              ? 'i-lucide-chevron-up'
              : 'i-lucide-chevron-down'
          "
          class="ml-auto"
        />
      </h3>

      <div v-show="isTradingPlanExpanded" class="section-content">
        <div class="plan-inputs">
          <div class="input-group">
            <label for="entry-price">Vùng mua (Entry)</label>
            <UInput
              id="entry-price"
              v-model.number="entryPrice"
              type="number"
              placeholder="25,000"
              :step="100"
              size="lg"
            >
              <template #trailing>
                <span class="text-gray-500 text-sm">đ</span>
              </template>
            </UInput>
          </div>

          <div class="input-group">
            <label for="target-price">Mục tiêu (Target)</label>
            <UInput
              id="target-price"
              v-model.number="targetPrice"
              type="number"
              placeholder="35,000"
              :step="100"
              size="lg"
              class="target-input"
            >
              <template #trailing>
                <span class="text-gray-500 text-sm">đ</span>
              </template>
            </UInput>
            <span
              v-if="targetChange !== null"
              class="input-hint"
              :class="targetChange >= 0 ? 'positive' : 'negative'"
              title="So với giá vào lệnh"
            >
              {{ formatPercent(targetChange, 1, true) }}
            </span>
          </div>

          <div class="input-group">
            <label for="stop-loss">Cắt lỗ (Stoploss)</label>
            <UInput
              id="stop-loss"
              v-model.number="stopLoss"
              type="number"
              placeholder="22,000"
              :step="100"
              size="lg"
              class="stoploss-input"
            >
              <template #trailing>
                <span class="text-gray-500 text-sm">đ</span>
              </template>
            </UInput>
            <span
              v-if="stopChange !== null"
              class="input-hint"
              :class="stopChange >= 0 ? 'positive' : 'negative'"
              title="So với giá vào lệnh"
            >
              {{ formatPercent(stopChange, 1, true) }}
            </span>
          </div>
        </div>

        <!-- Risk/Reward Summary -->
        <div v-if="riskRewardRatio" class="risk-reward">
          <UIcon name="i-lucide-scale" class="mr-2" />
          <span>Risk/Reward Ratio:</span>
          <span
            class="ratio-value"
            :class="{
              good: Number(riskRewardRatio) >= 2,
              bad: Number(riskRewardRatio) < 1,
            }"
          >
            1:{{ riskRewardRatio }}
          </span>
        </div>
      </div>
    </div>

    <!-- Notes Section -->
    <div class="notes-section">
      <h3
        class="section-title cursor-pointer select-none hover:opacity-80 transition-opacity"
        @click="isNotesExpanded = !isNotesExpanded"
      >
        <UIcon name="i-lucide-file-text" class="mr-2" />
        Ghi chú phân tích
        <UIcon
          :name="
            isNotesExpanded ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'
          "
          class="ml-auto"
        />
      </h3>

      <div v-show="isNotesExpanded" class="section-content">
        <!-- Editor Toolbar -->
        <div v-if="editor" class="editor-toolbar">
          <UButton
            :variant="editor.isActive('bold') ? 'solid' : 'ghost'"
            size="xs"
            icon="i-lucide-bold"
            @click="() => { editor?.chain().focus().toggleBold().run() }"
          />
          <UButton
            :variant="editor.isActive('italic') ? 'solid' : 'ghost'"
            size="xs"
            icon="i-lucide-italic"
            @click="() => { editor?.chain().focus().toggleItalic().run() }"
          />
          <UButton
            :variant="editor.isActive('bulletList') ? 'solid' : 'ghost'"
            size="xs"
            icon="i-lucide-list"
            @click="() => { editor?.chain().focus().toggleBulletList().run() }"
          />
          <UButton
            :variant="editor.isActive('orderedList') ? 'solid' : 'ghost'"
            size="xs"
            icon="i-lucide-list-ordered"
            @click="() => { editor?.chain().focus().toggleOrderedList().run() }"
          />
          <UButton
            :variant="
              editor.isActive('heading', { level: 2 }) ? 'solid' : 'ghost'
            "
            size="xs"
            icon="i-lucide-heading-2"
            @click="() => { editor?.chain().focus().toggleHeading({ level: 2 }).run() }"
          />
          <UButton
            :variant="
              editor.isActive('heading', { level: 3 }) ? 'solid' : 'ghost'
            "
            size="xs"
            icon="i-lucide-heading-3"
            @click="() => { editor?.chain().focus().toggleHeading({ level: 3 }).run() }"
          />
          <div class="toolbar-separator" />
          <UButton
            variant="ghost"
            size="xs"
            icon="i-lucide-image"
            aria-label="Chèn ảnh"
            title="Chèn ảnh (hoặc dán Ctrl+V, kéo thả vào ghi chú)"
            @click="() => { imagePicker?.click() }"
          />
          <input
            ref="imagePicker"
            type="file"
            accept="image/*"
            multiple
            class="hidden"
            @change="pickImages"
          >
        </div>

        <!-- Editor Content -->
        <div class="editor-wrapper">
          <EditorContent :editor="editor" />
        </div>
      </div>
    </div>

    <!-- Save Button -->
  </div>
</template>

<style scoped>
.trading-note-container {
  display: flex;
  flex-direction: column;
  gap: 1.5rem;
}

.section-title {
  display: flex;
  align-items: center;
  font-size: 1rem;
  font-weight: 600;
  margin-bottom: 1rem;
  color: var(--ui-text);
}

.trading-plan {
  padding: 1.25rem;
  background: var(--ui-bg-elevated);
  border-radius: 0.75rem;
  border: 1px solid var(--ui-border);
}

.plan-inputs {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 1rem;
}

@media (max-width: 768px) {
  .plan-inputs {
    grid-template-columns: 1fr;
  }
}

.input-group {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  position: relative;
}

.input-group label {
  font-size: 0.875rem;
  font-weight: 500;
  color: var(--ui-text-muted);
}

.input-hint {
  position: absolute;
  right: 0;
  top: 0;
  font-size: 0.75rem;
  font-weight: 600;
}

.input-hint.positive {
  color: #10b981;
}

.input-hint.negative {
  color: #ef4444;
}

.risk-reward {
  display: flex;
  align-items: center;
  margin-top: 1rem;
  padding-top: 1rem;
  border-top: 1px solid var(--ui-border);
  font-size: 0.875rem;
  color: var(--ui-text-muted);
}

.ratio-value {
  margin-left: 0.5rem;
  font-weight: 700;
  font-size: 1rem;
}

.ratio-value.good {
  color: #10b981;
}

.ratio-value.bad {
  color: #ef4444;
}

.notes-section {
  padding: 1.25rem;
  background: var(--ui-bg-elevated);
  border-radius: 0.75rem;
  border: 1px solid var(--ui-border);
}

.editor-toolbar {
  display: flex;
  gap: 0.25rem;
  padding: 0.5rem;
  margin-bottom: 0.5rem;
  background: var(--ui-bg);
  border-radius: 0.5rem;
  border: 1px solid var(--ui-border);
}

.editor-wrapper {
  border: 1px solid var(--ui-border);
  border-radius: 0.5rem;
  background: var(--ui-bg);
  overflow: auto;
  resize: vertical;
  min-height: 350px;
  max-height: 80vh;
}

.editor-wrapper :deep(.ProseMirror) {
  min-height: 230px;
  padding: 1rem;
  outline: none;
}

.editor-wrapper :deep(.ProseMirror p) {
  margin: 0.5rem 0;
}

.editor-wrapper :deep(.ProseMirror ul),
.editor-wrapper :deep(.ProseMirror ol) {
  padding-left: 1.5rem;
}

.editor-wrapper :deep(.ProseMirror h2) {
  font-size: 1.25rem;
  font-weight: 600;
  margin-top: 1rem;
}

.editor-wrapper :deep(.ProseMirror h3) {
  font-size: 1.1rem;
  font-weight: 600;
  margin-top: 0.75rem;
}

.editor-wrapper :deep(.ProseMirror img) {
  max-width: 100%;
  height: auto;
  border-radius: 0.5rem;
  margin: 0.75rem 0;
  cursor: pointer;
  transition: opacity 0.2s;
}

.editor-wrapper :deep(.ProseMirror img:hover) {
  opacity: 0.9;
}

.editor-wrapper :deep(.ProseMirror img.ProseMirror-selectednode) {
  outline: 2px solid var(--ui-primary);
  outline-offset: 2px;
}

.toolbar-separator {
  width: 1px;
  height: 1.5rem;
  background: var(--ui-border);
  margin: 0 0.25rem;
}
</style>

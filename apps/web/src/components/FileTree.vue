<script setup lang="ts">
import type { FileEntry } from '@xekipanel/protocol';
import { computed } from 'vue';

const props = defineProps<{
  nodeId: string;
  entry: FileEntry;
  depth: number;
  childrenMap: Record<string, FileEntry[]>;
  expanded: Set<string>;
  loading: Set<string>;
  errors: Record<string, string>;
  activePath: string;
}>();

const emit = defineEmits<{ toggle: [path: string]; select: [path: string] }>();

const isExpanded = computed(() => props.expanded.has(props.entry.path));
const isLoading = computed(() => props.loading.has(props.entry.path));
const kids = computed(() => props.childrenMap[props.entry.path] ?? []);
const active = computed(() => props.entry.path === props.activePath);
const error = computed(() => props.errors[props.entry.path] ?? '');
</script>

<template>
  <div>
    <div
      class="flex h-7 items-center rounded-[4px] pr-1 text-[12px] transition-colors duration-150"
      :class="active ? 'bg-[var(--app-accent-soft)] text-[var(--app-accent)]' : 'text-[var(--app-text-2)] hover:bg-[var(--app-panel-2)] hover:text-[var(--app-text)]'"
      :style="{ paddingLeft: `${depth * 12 + 2}px` }"
    >
      <button
        type="button"
        class="flex size-5 shrink-0 items-center justify-center rounded-[3px] text-[var(--app-text-3)] transition-colors hover:bg-[var(--app-panel-3)] hover:text-[var(--app-text)]"
        :aria-label="isExpanded ? `折叠 ${entry.name}` : `展开 ${entry.name}`"
        @click.stop="emit('toggle', entry.path)"
      >
        <UIcon v-if="isLoading" name="i-lucide-loader-circle" class="size-3 animate-spin" />
        <UIcon v-else :name="isExpanded ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3" />
      </button>
      <button
        type="button"
        class="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left focus-visible:outline-none"
        :title="entry.path"
        @click="emit('select', entry.path)"
      >
        <UIcon
          :name="isExpanded ? 'i-lucide-folder-open' : 'i-lucide-folder'"
          class="size-3.5 shrink-0"
          :class="active ? 'text-[var(--app-accent)]' : 'text-[var(--app-text-3)]'"
        />
        <span class="truncate">{{ entry.name }}</span>
      </button>
    </div>

    <div v-if="isExpanded && !isLoading">
      <div v-if="error" class="truncate py-1 text-[10.5px] text-[var(--app-danger)]" :style="{ paddingLeft: `${(depth + 1) * 12 + 22}px` }" :title="error">
        {{ error }}
      </div>
      <FileTree
        v-for="kid in kids"
        :key="kid.path"
        :node-id="nodeId"
        :entry="kid"
        :depth="depth + 1"
        :children-map="childrenMap"
        :expanded="expanded"
        :loading="loading"
        :errors="errors"
        :active-path="activePath"
        @toggle="emit('toggle', $event)"
        @select="emit('select', $event)"
      />
    </div>
  </div>
</template>

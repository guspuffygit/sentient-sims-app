import { MemoryEntity } from '../db/entities/MemoryEntity';
import { CreateMemoryRequest } from '../models/GetMemoryRequest';
import { MemoryListQuery } from '../models/MemoryListQuery';
import { ApiClient } from './ApiClient';
import { axiosClient } from './AxiosClient';

export class MemoriesClient extends ApiClient {
  /**
   * GET /memories/today
   * Retrieves the Sim day it is now, absent when no save is loaded.
   */
  async getToday(): Promise<{ game_day?: number }> {
    const response = await axiosClient.get<{ game_day?: number }>(`${this.apiUrl}/memories/today`);
    return response.data;
  }

  /**
   * GET /memories
   * Retrieves the newest memories that fit the query, oldest first.
   */
  async getMemories(query: MemoryListQuery = {}): Promise<MemoryEntity[]> {
    const params = {
      participant_id: query.participantId,
      search: query.search?.trim() || undefined,
      kinds: query.kinds?.length ? query.kinds.join(',') : undefined,
      before: query.beforeId,
    };
    const response = await axiosClient.get<MemoryEntity[]>(`${this.apiUrl}/memories`, { params });
    return response.data;
  }

  /**
   * GET /memories/:memoryId
   * Retrieves a specific memory by ID.
   */
  async getMemory(memoryId: string): Promise<MemoryEntity> {
    const response = await axiosClient.get<MemoryEntity>(`${this.apiUrl}/memories/${memoryId}`);
    return response.data;
  }

  /**
   * POST /memories
   * Creates a new memory.
   */
  async createMemory(request: CreateMemoryRequest): Promise<MemoryEntity> {
    const response = await axiosClient.post<MemoryEntity>(`${this.apiUrl}/memories`, request);
    return response.data;
  }

  /**
   * POST /memories/:memoryId
   * Updates an existing memory.
   */
  async updateMemory(memory: MemoryEntity): Promise<{ text: string }> {
    if (!memory.id) {
      throw new Error('Memory ID is required to update a memory.');
    }
    const response = await axiosClient.post<{ text: string }>(`${this.apiUrl}/memories/${memory.id}`, memory);
    return response.data;
  }

  /**
   * DELETE /memories/:memoryId
   * Deletes a specific memory by ID.
   */
  async deleteMemory(memoryId: string): Promise<{ text: string }> {
    const response = await axiosClient.delete<{ text: string }>(`${this.apiUrl}/memories/${memoryId}`);
    return response.data;
  }

  /**
   * DELETE /memories
   * Deletes all memories.
   */
  async deleteAllMemories(): Promise<{ text: string }> {
    const response = await axiosClient.delete<{ text: string }>(`${this.apiUrl}/memories`);
    return response.data;
  }
}

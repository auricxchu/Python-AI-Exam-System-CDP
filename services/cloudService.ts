
import { ExamConfig, ExamFeedbackPayload } from "../types";
import { supabase } from "./supabaseClient";
import { normalizeExamConfig } from "./examConfigService";
import { isNetworkError } from "../hooks/useNetworkStatus";

export interface CloudResult {
  success: boolean;
  error?: string;
  url?: string;
}

const createTicketId = () => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  return `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
};

export const cloudService = {
  /** The newest exam configuration, or null when nothing has been saved yet. Throws when the cloud cannot be read. */
  fetchExamConfig: async (): Promise<ExamConfig | null> => {
    if (!supabase) throw new Error("Supabase not configured");
    const { data, error } = await supabase
      .from('question_bank')
      .select('id, data')
      .order('updated_at', { ascending: false })
      .limit(1)
      .abortSignal(AbortSignal.timeout(15_000))
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data?.data) return null;
    // Very old versions stored only the list of questions.
    const stored = Array.isArray(data.data) ? { questionBank: data.data } : data.data;
    return { ...normalizeExamConfig(stored), version: data.id };
  },

  /**
   * Upload an image asset for a question
   */
  uploadImage: async (file: File): Promise<CloudResult> => {
    if (!supabase) {
      return { success: false, error: "未配置 Supabase，无法上传图片" };
    }

    try {
      // FORCE SAFE FILENAME: Use numeric timestamp + random string to avoid Chinese char issues in URL
      const fileExt = file.name.split('.').pop() || 'png';
      const fileName = `${Date.now()}_${Math.random().toString(36).substring(7)}.${fileExt}`;
      const filePath = `questions/${fileName}`;

      console.log(`Uploading ${file.name} as ${filePath}`);

      // Upload to 'exam-assets' bucket
      const { error: uploadError } = await supabase
        .storage
        .from('exam-assets')
        .upload(filePath, file, {
          cacheControl: '3600',
          upsert: false
        });

      if (uploadError) {
        console.error("Supabase Upload Error:", uploadError);
        if (uploadError.message.includes("Bucket not found")) {
            return { success: false, error: "请在 Supabase 创建名为 'exam-assets' 的公开存储桶" };
        }
        if (uploadError.message.includes("row-level security") || uploadError.message.includes("violates row-level security policy")) {
            return { success: false, error: "权限不足：请在 Supabase Storage 检查 'exam-assets' 的 RLS 策略 (需允许 public insert)" };
        }
        throw uploadError;
      }

      // Get Public URL
      const { data: { publicUrl } } = supabase
        .storage
        .from('exam-assets')
        .getPublicUrl(filePath);

      console.log("Image available at:", publicUrl);

      return { success: true, url: publicUrl };

    } catch (e: any) {
      if (isNetworkError(e)) {
        console.warn("Image upload: Network offline");
        return { success: false, error: "网络连接已断开，无法上传图片" };
      }
      console.error("Image upload error:", e);
      return { success: false, error: e.message || "上传失败 (请检查服务器 RLS 策略)" };
    }
  },

  submitExamFeedback: async (payload: ExamFeedbackPayload): Promise<CloudResult> => {
    const backupKey = `exam_feedback_${payload.studentId}_${Date.now()}`;
    const createdAt = new Date().toISOString();
    const ticketId = createTicketId();
    const normalizedCategory = payload.category === "grading" ? "grading" : payload.category === "other" ? "other" : "technical";

    try {
      localStorage.setItem(
        backupKey,
        JSON.stringify({
          ticketId,
          createdAt,
          ...payload
        })
      );
    } catch (error) {
      console.warn("Local feedback backup failed", error);
    }

    if (!supabase) {
      return { success: false, error: "Supabase not configured" };
    }

    try {
      const filePath = `${payload.studentId}/${createdAt.replace(/[:.]/g, "-")}_${normalizedCategory}_${ticketId}.json`;
      const feedbackBlob = new Blob(
        [
          JSON.stringify(
            {
              ticketId,
              createdAt,
              ...payload
            },
            null,
            2
          )
        ],
        { type: "application/json;charset=utf-8" }
      );

      const { error: uploadError } = await supabase
        .storage
        .from("exam-feedbacks")
        .upload(filePath, feedbackBlob, {
          cacheControl: "3600",
          upsert: false,
          contentType: "application/json"
        });

      if (uploadError) {
        if (uploadError.message.includes("Bucket not found")) {
          return { success: false, error: "请先在 Supabase 创建名为 'exam-feedbacks' 的反馈存储桶" };
        }
        throw uploadError;
      }

      const { error: dbError } = await supabase
        .from("exam_feedback_tickets")
        .insert([
          {
            ticket_id: ticketId,
            category: normalizedCategory,
            message: payload.message.trim(),
            student_id: payload.studentId,
            student_name: payload.studentName,
            exam_title: payload.examTitle,
            exam_started_at: payload.startTime,
            exam_finished_at: payload.endTime,
            score: payload.score,
            ai_provider: payload.aiProvider || null,
            report_url: payload.reportUrl || null,
            storage_path: filePath,
            exam_context: payload.examContext || {},
            client_context: payload.clientContext || {}
          }
        ]);

      if (dbError) throw dbError;

      return { success: true, url: filePath };
    } catch (error: any) {
      if (isNetworkError(error)) {
        console.warn("Feedback submit: Network offline");
        return { success: false, error: "网络连接已断开，反馈已保存到本地" };
      }
      console.error("Feedback submit error:", error);
      return { success: false, error: error?.message || "Unknown error" };
    }
  },

  /**
   * Submit satisfaction rating for exam grading
   */
  submitSatisfactionRating: async (params: {
    studentId: string;
    studentName: string;
    examTitle: string;
    score: number;
    rating: number;
    aiProvider?: string;
  }): Promise<CloudResult> => {
    if (!supabase) {
      return { success: false, error: "Supabase not configured" };
    }
    try {
      const { error } = await supabase
        .from("satisfaction_ratings")
        .insert([{
          student_id: params.studentId,
          student_name: params.studentName,
          exam_title: params.examTitle,
          score: Math.round(params.score),
          rating: params.rating,
          ai_provider: params.aiProvider || null,
        }]);
      if (error) throw error;
      return { success: true };
    } catch (error: any) {
      if (isNetworkError(error)) {
        return { success: false, error: "网络不可用，评价已保存到本地" };
      }
      console.warn("Satisfaction rating submit error:", error);
      return { success: false, error: error?.message || "Unknown error" };
    }
  }
};

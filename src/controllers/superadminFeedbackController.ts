// D:\Projek BPOM\backend-bpom\src\controllers\superadminFeedbackController.ts
import { Request, Response } from "express";
import Feedback from "../models/Feedback";
import Pendaftaran from "../models/pendaftaran";

type MentorInfo = {
  _id: string;
  name: string;
  email: string;
};

async function buildPesertaMentorMaps() {
  const pendaftaranList = await Pendaftaran.find({ status: "Disetujui" })
    .select("peserta.user peserta.email peserta.mentor")
    .populate("peserta.mentor", "name email")
    .lean();

  const mentorByUserId = new Map<string, MentorInfo>();
  const mentorByEmail = new Map<string, MentorInfo>();

  for (const pendaftaran of pendaftaranList as any[]) {
    for (const ps of pendaftaran.peserta || []) {
      if (!ps?.mentor?.name) continue;
      const mentorInfo: MentorInfo = {
        _id: ps.mentor._id?.toString() || "",
        name: ps.mentor.name,
        email: ps.mentor.email || "",
      };
      if (ps.user) mentorByUserId.set(ps.user.toString(), mentorInfo);
      if (ps.email) {
        mentorByEmail.set(String(ps.email).trim().toLowerCase(), mentorInfo);
      }
    }
  }

  return { mentorByUserId, mentorByEmail };
}

/* ================= GET ALL FEEDBACK (SUPERADMIN) ================= */
export const getAllFeedback = async (req: any, res: Response) => {
  try {
    const [feedbackList, { mentorByUserId, mentorByEmail }] = await Promise.all([
      Feedback.find()
        .populate("user", "name email")
        .populate("mentorRespondedBy", "name email")
        .sort({ createdAt: -1 }),
      buildPesertaMentorMaps(),
    ]);

    const enriched = feedbackList.map((fb) => {
      const fbObj: any = fb.toObject();
      const userId = fbObj.user?._id?.toString() || "";
      const userEmail = String(fbObj.user?.email || "")
        .trim()
        .toLowerCase();
      const assignedMentor =
        (userId && mentorByUserId.get(userId)) ||
        (userEmail && mentorByEmail.get(userEmail)) ||
        fbObj.mentorRespondedBy ||
        null;

      return {
        ...fbObj,
        showOnLanding: Boolean(fbObj.showOnLanding),
        landingTextSource: fbObj.landingTextSource || "auto",
        mentor: assignedMentor,
      };
    });

    res.json(enriched);
  } catch (err) {
    console.error("[GET ALL FEEDBACK]", err);
    res.status(500).json({ message: "Gagal mengambil data feedback" });
  }
};

/* ================= TOGGLE VISIBILITAS TESTIMONI LANDING PAGE ================= */
export const updateFeedbackLandingVisibility = async (
  req: Request,
  res: Response,
) => {
  try {
    const { id } = req.params;
    const { showOnLanding, landingTextSource } = req.body || {};

    if (typeof showOnLanding !== "boolean") {
      return res.status(400).json({
        message: "Nilai showOnLanding harus berupa boolean (true/false)",
      });
    }

    const updatePayload: Record<string, unknown> = { showOnLanding };
    if (
      landingTextSource === "auto" ||
      landingTextSource === "bpom" ||
      landingTextSource === "mentor"
    ) {
      updatePayload.landingTextSource = landingTextSource;
    }

    const updated = await Feedback.findByIdAndUpdate(
      id,
      { $set: updatePayload },
      { new: true },
    )
      .select("_id showOnLanding landingTextSource")
      .lean();

    if (!updated) {
      return res.status(404).json({ message: "Feedback tidak ditemukan" });
    }

    return res.json({
      message: showOnLanding
        ? "Feedback ditampilkan di Landing Page"
        : "Feedback disembunyikan dari Landing Page",
      feedback: updated,
    });
  } catch (err) {
    console.error("[UPDATE FEEDBACK LANDING VISIBILITY]", err);
    return res
      .status(500)
      .json({ message: "Gagal memperbarui visibilitas testimoni" });
  }
};

/* ================= GET FEEDBACK STATISTICS ================= */
export const getFeedbackStatistics = async (req: any, res: Response) => {
  try {
    const feedbackList = await Feedback.find();

    const statistics = {
      total: feedbackList.length,
      sentToMentor: feedbackList.filter((f) => f.isFeedbackMentorSent).length,
      notSentToMentor: feedbackList.filter((f) => !f.isFeedbackMentorSent)
        .length,
      responded: feedbackList.filter((f) => f.mentorResponse).length,
      unresponded: feedbackList.filter(
        (f) => !f.mentorResponse && f.isFeedbackMentorSent,
      ).length,
      byMonth: {} as Record<string, number>,
      byStatus: {
        Dikirim: feedbackList.filter((f) => f.status === "Dikirim").length,
        Dibaca: feedbackList.filter((f) => f.status === "Dibaca").length,
        Direspon: feedbackList.filter((f) => f.status === "Direspon").length,
      },
    };

    // Group by month
    feedbackList.forEach((f) => {
      if (f.month) {
        statistics.byMonth[f.month] = (statistics.byMonth[f.month] || 0) + 1;
      }
    });

    res.json(statistics);
  } catch (err) {
    console.error("[GET FEEDBACK STATISTICS]", err);
    res.status(500).json({ message: "Gagal mengambil statistik feedback" });
  }
};

/* ================= GET FEEDBACK BY USER ================= */
export const getFeedbackByUser = async (req: any, res: Response) => {
  try {
    const { userId } = req.params;

    const feedbackList = await Feedback.find({ user: userId })
      .populate("user", "name email")
      .populate("mentorRespondedBy", "name email")
      .sort({ month: -1 });

    res.json(feedbackList);
  } catch (err) {
    console.error("[GET FEEDBACK BY USER]", err);
    res.status(500).json({ message: "Gagal mengambil feedback user" });
  }
};

/* ================= GET FEEDBACK DETAIL ================= */
export const getFeedbackDetail = async (req: any, res: Response) => {
  try {
    const { id } = req.params;

    const feedback = await Feedback.findById(id)
      .populate("user", "name email")
      .populate("mentorRespondedBy", "name email");

    if (!feedback) {
      return res.status(404).json({ message: "Feedback tidak ditemukan" });
    }

    res.json(feedback);
  } catch (err) {
    console.error("[GET FEEDBACK DETAIL]", err);
    res.status(500).json({ message: "Gagal mengambil detail feedback" });
  }
};

/* ================= GET PESERTA FEEDBACK SUMMARY ================= */
export const getPesertaFeedbackSummary = async (req: any, res: Response) => {
  try {
    const [feedbackList, { mentorByUserId, mentorByEmail }] = await Promise.all([
      Feedback.find()
        .populate("user", "name email")
        .populate("mentorRespondedBy", "name email"),
      buildPesertaMentorMaps(),
    ]);

    const pesertaMap = new Map();

    feedbackList.forEach((feedback) => {
      if (!feedback.user) return;

      const user =
        typeof feedback.user === "object" && "name" in feedback.user
          ? (feedback.user as any)
          : null;

      if (!user) return;

      const userId = user._id.toString();
      const userEmail = String(user.email || "")
        .trim()
        .toLowerCase();
      const respondedBy =
        feedback.mentorRespondedBy &&
        typeof feedback.mentorRespondedBy === "object" &&
        "name" in feedback.mentorRespondedBy
          ? (feedback.mentorRespondedBy as any)
          : null;

      const assignedMentor =
        mentorByUserId.get(userId) ||
        (userEmail ? mentorByEmail.get(userEmail) : undefined) ||
        (respondedBy
          ? {
              _id: respondedBy._id?.toString() || "",
              name: respondedBy.name,
              email: respondedBy.email || "",
            }
          : null);

      if (!pesertaMap.has(userId)) {
        pesertaMap.set(userId, {
          _id: userId,
          name: user.name,
          email: user.email,
          mentor: assignedMentor,
          totalFeedback: 0,
          sentToMentor: 0,
          notSentToMentor: 0,
          responded: 0,
          unresponded: 0,
          feedbackMonths: [],
          lastFeedbackDate: null,
        });
      } else if (!pesertaMap.get(userId).mentor && assignedMentor) {
        pesertaMap.get(userId).mentor = assignedMentor;
      }

      const peserta = pesertaMap.get(userId);
      peserta.totalFeedback++;

      if (feedback.isFeedbackMentorSent) {
        peserta.sentToMentor++;
        if (feedback.mentorResponse) {
          peserta.responded++;
        } else {
          peserta.unresponded++;
        }
      } else {
        peserta.notSentToMentor++;
      }

      // Tambahkan bulan ke array
      if (!peserta.feedbackMonths.includes(feedback.month)) {
        peserta.feedbackMonths.push(feedback.month);
      }

      // Update last feedback date
      if (
        !peserta.lastFeedbackDate ||
        new Date(feedback.createdAt) > new Date(peserta.lastFeedbackDate)
      ) {
        peserta.lastFeedbackDate = feedback.createdAt;
      }
    });

    // Sort months untuk setiap peserta
    pesertaMap.forEach((peserta) => {
      peserta.feedbackMonths.sort((a: string, b: string) => {
        const [yearA, monthA] = a.split("-").map(Number);
        const [yearB, monthB] = b.split("-").map(Number);
        if (yearA !== yearB) return yearB - yearA;
        return monthB - monthA;
      });
    });

    const pesertaArray = Array.from(pesertaMap.values()).sort((a, b) => {
      if (!a.lastFeedbackDate) return 1;
      if (!b.lastFeedbackDate) return -1;
      return (
        new Date(b.lastFeedbackDate).getTime() -
        new Date(a.lastFeedbackDate).getTime()
      );
    });

    res.json(pesertaArray);
  } catch (err) {
    console.error("[GET PESERTA FEEDBACK SUMMARY]", err);
    res
      .status(500)
      .json({ message: "Gagal mengambil ringkasan feedback peserta" });
  }
};

// ================= GET FEEDBACK DETAIL PESERTA =================
export const getSurveyStatistics = async (req: any, res: Response) => {
  try {
    const feedbackList = await Feedback.find();

    const result = {
      kepuasanMagang: 0,
      rekomendasiProgram: 0,
      kemudahanProses: 0,
      peningkatanSkill: 0,
      total: feedbackList.length,
    };

    feedbackList.forEach((f) => {
      if (!f.survey) return;

      result.kepuasanMagang += f.survey.kepuasanMagang;
      result.rekomendasiProgram += f.survey.rekomendasiProgram;
      result.kemudahanProses += f.survey.kemudahanProses;
      result.peningkatanSkill += f.survey.peningkatanSkill;
    });

    res.json({
      kepuasanMagang: result.kepuasanMagang / result.total,
      rekomendasiProgram: result.rekomendasiProgram / result.total,
      kemudahanProses: result.kemudahanProses / result.total,
      peningkatanSkill: result.peningkatanSkill / result.total,
      total: result.total,
    });
  } catch (err) {
    res.status(500).json({ message: "Gagal mengambil survey" });
  }
};

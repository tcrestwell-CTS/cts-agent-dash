import { EventRsvpList } from "@/components/group/EventRsvp";
import { GroupPayAdminCard } from "@/components/group/GroupPayAdmin";
import DOMPurify from "dompurify";
import { useState, useEffect, useRef, useCallback } from "react";
import { Link as RouterLink, useParams, useNavigate } from "react-router-dom";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { validateHeroImage } from "@/lib/heroImageQuality";
import { mergeGroupLandingContent } from "@/lib/groupLandingContent";
import { UnsplashPicker } from "@/components/trips/UnsplashPicker";
import type { CelebrationConfig } from "@/components/group/CelebrationSection";
import {
  ArrowLeft,
  Eye,
  Copy,
  ExternalLink,
  ImagePlus,
  Link,
  X,
  Loader2,
  Bold,
  Italic,
  Underline,
  List,
  ListOrdered,
  GripVertical,
  Plus,
  Trash2,
  ClipboardPaste,
  ChevronRight,
  Save,
  Facebook,
  Sparkles,
  Search,
} from "lucide-react";

const cleanRichText = (html: string) => DOMPurify.sanitize(html, {
  ALLOWED_TAGS: ["p", "br", "b", "strong", "i", "em", "u", "ul", "ol", "li", "h1", "h2", "h3", "blockquote", "a"],
  ALLOWED_ATTR: ["href", "target", "rel"],
});
const escapeRichText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");

// ─── Types ────────────────────────────────────────────
interface FeatureImage {
  id: string;
  url: string;
  caption?: string;
}

interface AdditionalSection {
  id: string;
  title: string;
  content: string;
  rsvp_enabled?: boolean;
}

interface LandingContent {
  feature_images: FeatureImage[];
  additional_sections: AdditionalSection[];
  inclusions?: string[];
  notice_banner?: { enabled?: boolean; text?: string };
  signup_button_label?: string;
  signup_enabled?: boolean;
  cta_enabled?: boolean;
  cta_button_label?: string;
  cta_link?: string;
  celebration?: CelebrationConfig;
}

const generateId = () => crypto.randomUUID();

// ─── Component ────────────────────────────────────────
const GroupLandingBuilder = () => {
  const { tripId } = useParams<{ tripId: string }>();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [trip, setTrip] = useState<any>(null);

  // Core fields
  const [landingEnabled, setLandingEnabled] = useState(false);
  const [publicListing, setPublicListing] = useState(false);
  const [publicSlug, setPublicSlug] = useState("");
  const [publicCollection, setPublicCollection] = useState("");
  const [savingListing, setSavingListing] = useState(false);
  const [landingHeadline, setLandingHeadline] = useState("");
  const [landingDescription, setLandingDescription] = useState("");
  const [heroImageUrl, setHeroImageUrl] = useState("");

  // Rich content
  const [featureImages, setFeatureImages] = useState<FeatureImage[]>([]);
  const [additionalSections, setAdditionalSections] = useState<AdditionalSection[]>([]);
  const [inclusions, setInclusions] = useState<string[]>([]);
  const [inclusionInput, setInclusionInput] = useState("");

  // Notice banner
  const [noticeEnabled, setNoticeEnabled] = useState(false);
  const [noticeText, setNoticeText] = useState("");

  // Settings
  const [signupEnabled, setSignupEnabled] = useState(true);
  const [signupButtonLabel, setSignupButtonLabel] = useState("");
  const [ctaEnabled, setCtaEnabled] = useState(false);
  const [ctaButtonLabel, setCtaButtonLabel] = useState("");
  const [ctaLink, setCtaLink] = useState("");

  const [celebration, setCelebration] = useState<CelebrationConfig>({ enabled: false, photos: [] });
  const [uploadingCeleb, setUploadingCeleb] = useState(false);
  const celebFileRef = useRef<HTMLInputElement>(null);
  const updateCeleb = (patch: Partial<CelebrationConfig>) => setCelebration((c) => ({ ...c, ...patch }));
  const uploadCelebPhotos = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploadingCeleb(true);
    const added: { id: string; url: string }[] = [];
    for (const file of Array.from(files)) {
      if (!file.type.startsWith("image/") || file.size > 8 * 1024 * 1024) { toast.error(`${file.name}: image under 8MB required`); continue; }
      const id = generateId();
      const path = `${tripId}/celebration-${id}.${file.name.split(".").pop()}`;
      const { error } = await supabase.storage.from("trip-covers").upload(path, file, { upsert: true, cacheControl: "31536000" });
      if (error) { toast.error(`Failed to upload ${file.name}`); continue; }
      added.push({ id, url: supabase.storage.from("trip-covers").getPublicUrl(path).data.publicUrl });
    }
    setCelebration((c) => ({ ...c, photos: [...(c.photos || []), ...added] }));
    if (added.length) toast.success(`${added.length} photo(s) added — remember to save`);
    setUploadingCeleb(false);
    if (celebFileRef.current) celebFileRef.current.value = "";
  };

  // UI state
  const [heroUrlInput, setHeroUrlInput] = useState("");
  const [showHeroUrlInput, setShowHeroUrlInput] = useState(false);
  const [uploadingHero, setUploadingHero] = useState(false);
  const [uploadingFeature, setUploadingFeature] = useState(false);
  const [featureUrlInput, setFeatureUrlInput] = useState("");
  const [showFeatureUrlInput, setShowFeatureUrlInput] = useState(false);
  const [dragOverFeature, setDragOverFeature] = useState(false);
  const [draggedImageIdx, setDraggedImageIdx] = useState<number | null>(null);
  const [aiIdea, setAiIdea] = useState("");
  const [aiGenerating, setAiGenerating] = useState(false);
  const [showUnsplash, setShowUnsplash] = useState(false);

  const heroFileRef = useRef<HTMLInputElement>(null);
  const featureFileRef = useRef<HTMLInputElement>(null);
  const overviewRef = useRef<HTMLDivElement>(null);

  // ─── Fetch ────────────────────────────────────────
  const fetchTrip = async () => {
    if (!tripId) return;
    const { data, error } = await supabase
      .from("trips")
      .select("*")
      .eq("id", tripId)
      .single();

    if (error || !data) {
      toast.error("Trip not found");
      navigate("/trips");
      return;
    }

    const d = data as any;
    if (d.trip_type !== "group") {
      toast.error("Landing pages are only available for group trips");
      navigate(`/trips/${tripId}`);
      return;
    }

    setTrip(d);
    setLandingEnabled(d.group_landing_enabled || false);
    setPublicListing(d.public_listing || false);
    setPublicSlug(d.public_slug || "");
    setPublicCollection(d.public_collection || "");
    setLandingHeadline(d.group_landing_headline || "");
    setLandingDescription(d.group_landing_description || "");
    setHeroImageUrl(d.cover_image_url || "");

    const content: LandingContent = d.group_landing_content || {
      feature_images: [],
      additional_sections: [],
    };
    setFeatureImages(content.feature_images || []);
    setAdditionalSections(content.additional_sections || []);
    setInclusions(content.inclusions || []);
    setNoticeEnabled(content.notice_banner?.enabled || false);
    setNoticeText(content.notice_banner?.text || "");
    setSignupEnabled(content.signup_enabled !== false);
    setSignupButtonLabel(content.signup_button_label || "");
    setCtaEnabled(content.cta_enabled || false);
    setCtaButtonLabel(content.cta_button_label || "");
    setCtaLink(content.cta_link || "");
    setCelebration(content.celebration || { enabled: false, photos: [] });
    setLoading(false);
  };

  useEffect(() => {
    fetchTrip();
  }, [tripId]);

  // ─── Overview rich-text init ──────────────────────
  useEffect(() => {
    if (overviewRef.current && landingDescription && !overviewRef.current.innerHTML) {
      overviewRef.current.innerHTML = cleanRichText(landingDescription);
    }
  }, [landingDescription, loading]);

  // ─── Toggle ───────────────────────────────────────
  const handleToggle = async (enabled: boolean) => {
    setLandingEnabled(enabled);
    const { error } = await supabase
      .from("trips")
      .update({ group_landing_enabled: enabled } as any)
      .eq("id", tripId!);
    if (error) {
      toast.error("Failed to update");
      setLandingEnabled(!enabled);
    } else {
      toast.success(enabled ? "Landing page enabled" : "Landing page disabled");
    }
  };

  // ─── Public website listing ───────────────────────
  const PUBLIC_COLLECTIONS = ["Signature Cruises", "Couples Collection", "Her World", "Elite", "Bucket List Adventures", "Sports & Entertainment"];
  const handleSaveListing = async () => {
    const slug = publicSlug.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    if (publicListing && !slug) { toast.error("Add a web address (slug) before listing this trip."); return; }
    if (publicListing && !(trip?.group_landing_enabled && trip?.booking_flow_enabled)) {
      toast.error("Turn on the landing page and the booking flow first, so visitors can actually reserve.");
      return;
    }
    setSavingListing(true);
    const { error } = await supabase
      .from("trips")
      .update({ public_listing: publicListing, public_slug: slug || null, public_collection: publicCollection || null } as any)
      .eq("id", tripId!);
    setSavingListing(false);
    if (error) {
      toast.error(error.message?.includes("trips_public_slug_key") ? "That web address is already used by another trip." : "Could not save the website listing.");
      return;
    }
    setPublicSlug(slug);
    toast.success(publicListing ? "Listed on crestwellgetaways.com" : "Not listed on the public website");
  };

  // ─── Save all ─────────────────────────────────────
  const handleSave = async () => {
    setSaving(true);
    const overviewHtml = cleanRichText(overviewRef.current?.innerHTML || landingDescription);
    const content = mergeGroupLandingContent(trip?.group_landing_content, {
      feature_images: featureImages,
      additional_sections: additionalSections,
      inclusions,
      notice_banner: { enabled: noticeEnabled, text: noticeText.trim() },
      signup_enabled: signupEnabled,
      signup_button_label: signupButtonLabel,
      cta_enabled: ctaEnabled,
      cta_button_label: ctaButtonLabel,
      cta_link: ctaLink,
      celebration,
    });

    const { error } = await supabase
      .from("trips")
      .update({
        group_landing_headline: landingHeadline || null,
        group_landing_description: overviewHtml || null,
        cover_image_url: heroImageUrl || null,
        group_landing_content: content,
      } as any)
      .eq("id", tripId!);

    if (error) {
      toast.error("Failed to save changes");
    } else {
      setLandingDescription(overviewHtml);
      setTrip((current: any) => ({ ...current, group_landing_content: content }));
      toast.success("Landing page saved");
    }
    setSaving(false);
  };

  // ─── AI overview generator ────────────────────────
  const generateOverview = async () => {
    if (!aiIdea.trim()) {
      toast.error("Type a brief idea first");
      return;
    }
    setAiGenerating(true);
    try {
      const { data, error } = await supabase.functions.invoke("itinerary-ai-action", {
        body: {
          action: "trip_overview",
          tripName: trip?.name,
          destination: trip?.destination,
          departDate: trip?.start_date,
          returnDate: trip?.end_date,
          instructions: aiIdea.trim(),
        },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      const text = String(data?.overview || "").trim();
      if (!text) throw new Error("The AI returned an empty response");
      const html = cleanRichText(escapeRichText(text).split(/\n{2,}/).map((p: string) => `<p>${p.replace(/\n/g, "<br>")}</p>`).join(""));
      if (overviewRef.current) overviewRef.current.innerHTML = html;
      setLandingDescription(html);
      toast.success("Overview drafted — review and edit before saving");
    } catch (e: any) {
      toast.error(e.message || "AI request failed");
    } finally {
      setAiGenerating(false);
    }
  };

  // ─── Overview formatting ──────────────────────────
  const execFormat = (command: string, value?: string) => {
    document.execCommand(command, false, value);
    overviewRef.current?.focus();
  };

  // ─── Hero image ───────────────────────────────────
  const handleHeroUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const validation = await validateHeroImage(file);
    if ("message" in validation) { toast.error(validation.message); return; }
    setUploadingHero(true);
    try {
      const ext = file.name.split(".").pop();
      const path = `${tripId}/landing-hero.${ext}`;
      const { error } = await supabase.storage.from("trip-covers").upload(path, file, { upsert: true, cacheControl: "31536000" });
      if (error) throw error;
      const { data: { publicUrl } } = supabase.storage.from("trip-covers").getPublicUrl(path);
      setHeroImageUrl(publicUrl);
      await supabase.from("trips").update({ cover_image_url: publicUrl } as any).eq("id", tripId!);
      toast.success("Hero image uploaded");
    } catch { toast.error("Failed to upload image"); }
    finally { setUploadingHero(false); if (heroFileRef.current) heroFileRef.current.value = ""; }
  };

  const handleHeroUrlSubmit = async () => {
    if (!heroUrlInput.trim()) return;
    setHeroImageUrl(heroUrlInput.trim());
    setShowHeroUrlInput(false);
    await supabase.from("trips").update({ cover_image_url: heroUrlInput.trim() } as any).eq("id", tripId!);
    toast.success("Hero image URL saved");
    setHeroUrlInput("");
  };

  const handleRemoveHero = async () => {
    setHeroImageUrl("");
    await supabase.from("trips").update({ cover_image_url: null } as any).eq("id", tripId!);
    toast.success("Hero image removed");
  };

  const handleHeroPaste = useCallback(async (e: React.ClipboardEvent) => {
    const items = e.clipboardData.items;
    for (const item of Array.from(items)) {
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          const validation = await validateHeroImage(file);
          if ("message" in validation) { toast.error(validation.message); return; }
          setUploadingHero(true);
          try {
            const ext = file.type.split("/")[1] || "png";
            const path = `${tripId}/hero-${Date.now()}.${ext}`;
            const { error } = await supabase.storage.from("trip-covers").upload(path, file, { upsert: true, cacheControl: "31536000" });
            if (error) throw error;
            const { data: { publicUrl } } = supabase.storage.from("trip-covers").getPublicUrl(path);
            setHeroImageUrl(publicUrl);
            await supabase.from("trips").update({ cover_image_url: publicUrl } as any).eq("id", tripId!);
            toast.success("Hero image pasted");
          } catch { toast.error("Failed to upload pasted image"); }
          finally { setUploadingHero(false); }
          return;
        }
      }
    }
    const text = e.clipboardData.getData("text/plain");
    if (text && (text.startsWith("http://") || text.startsWith("https://")) && /\.(jpg|jpeg|png|gif|webp|svg)/i.test(text)) {
      e.preventDefault();
      setHeroImageUrl(text);
      await supabase.from("trips").update({ cover_image_url: text } as any).eq("id", tripId!);
      toast.success("Hero image added from clipboard");
    }
  }, [tripId]);

  // ─── Feature images ───────────────────────────────
  const uploadFeatureImage = async (file: File) => {
    if (!file.type.startsWith("image/")) { toast.error("Please select an image file"); return; }
    if (file.size > 5 * 1024 * 1024) { toast.error("Image must be under 5MB"); return; }
    setUploadingFeature(true);
    try {
      const id = generateId();
      const ext = file.name.split(".").pop();
      const path = `${tripId}/feature-${id}.${ext}`;
      const { error } = await supabase.storage.from("trip-covers").upload(path, file, { upsert: true });
      if (error) throw error;
      const { data: { publicUrl } } = supabase.storage.from("trip-covers").getPublicUrl(path);
      setFeatureImages((prev) => [...prev, { id, url: publicUrl }]);
      toast.success("Image added");
    } catch { toast.error("Failed to upload image"); }
    finally { setUploadingFeature(false); if (featureFileRef.current) featureFileRef.current.value = ""; }
  };

  const handleFeatureUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) uploadFeatureImage(file);
  };

  const handleFeatureUrlAdd = () => {
    if (!featureUrlInput.trim()) return;
    setFeatureImages((prev) => [...prev, { id: generateId(), url: featureUrlInput.trim() }]);
    setFeatureUrlInput("");
    setShowFeatureUrlInput(false);
    toast.success("Image added");
  };

  const removeFeatureImage = (id: string) => {
    setFeatureImages((prev) => prev.filter((img) => img.id !== id));
  };

  const updateFeatureCaption = (id: string, caption: string) => {
    setFeatureImages((prev) => prev.map((img) => (img.id === id ? { ...img, caption } : img)));
  };

  const handleFeatureDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragOverFeature(false);

      if (draggedImageIdx !== null) {
        const targetEl = (e.target as HTMLElement).closest("[data-img-idx]");
        if (targetEl) {
          const targetIdx = parseInt(targetEl.getAttribute("data-img-idx") || "0");
          if (targetIdx !== draggedImageIdx) {
            setFeatureImages((prev) => {
              const updated = [...prev];
              const [moved] = updated.splice(draggedImageIdx, 1);
              updated.splice(targetIdx, 0, moved);
              return updated;
            });
          }
        }
        setDraggedImageIdx(null);
        return;
      }

      const files = e.dataTransfer.files;
      if (files.length > 0) {
        Array.from(files).forEach((file) => {
          if (file.type.startsWith("image/")) uploadFeatureImage(file);
        });
        return;
      }

      const url = e.dataTransfer.getData("text/plain");
      if (url && (url.startsWith("http://") || url.startsWith("https://"))) {
        setFeatureImages((prev) => [...prev, { id: generateId(), url }]);
        toast.success("Image added");
      }
    },
    [draggedImageIdx, tripId]
  );

  const handleFeaturePaste = useCallback(
    (e: React.ClipboardEvent) => {
      const items = e.clipboardData.items;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            uploadFeatureImage(file);
            return;
          }
        }
      }
      const text = e.clipboardData.getData("text/plain");
      if (text && (text.startsWith("http://") || text.startsWith("https://")) && /\.(jpg|jpeg|png|gif|webp|svg)/i.test(text)) {
        e.preventDefault();
        setFeatureImages((prev) => [...prev, { id: generateId(), url: text }]);
        toast.success("Image added from clipboard");
      }
    },
    [tripId]
  );

  // ─── Additional sections ──────────────────────────
  const addSection = () => {
    setAdditionalSections((prev) => [
      ...prev,
      { id: generateId(), title: "", content: "" },
    ]);
  };

  const updateSection = (id: string, field: "title" | "content" | "rsvp_enabled", value: string | boolean) => {
    setAdditionalSections((prev) =>
      prev.map((s) => (s.id === id ? { ...s, [field]: value } : s))
    );
  };

  const removeSection = (id: string) => {
    setAdditionalSections((prev) => prev.filter((s) => s.id !== id));
  };

  // ─── URL ──────────────────────────────────────────
  const getPublicBaseUrl = () => "https://app.crestwelltravels.com";

  const landingUrl = trip?.share_token ? `${getPublicBaseUrl()}/group/${trip.share_token}` : null;
  const previewPath = trip?.share_token ? `/group/${trip.share_token}` : null;
  const copyUrl = () => {
    if (landingUrl) { navigator.clipboard.writeText(landingUrl); toast.success("Link copied!"); }
  };

  const openFacebookShare = () => {
    if (landingUrl) {
      const fbUrl = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(landingUrl)}`;
      window.open(fbUrl, "_blank", "width=620,height=430");
    }
  };

  // ─── Loading ──────────────────────────────────────
  if (loading) {
    return (
      <DashboardLayout>
        <div className="space-y-6">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-48" />
          <Skeleton className="h-64" />
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      {/* ─── Top Bar ──────────────────────────────── */}
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={() => navigate(`/trips/${tripId}`)}>
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <div>
            <h1 className="text-xl font-semibold">{trip?.trip_name || "Group Trip"}</h1>
            <p className="text-xs text-muted-foreground">Landing Page</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => navigate(`/trips/${tripId}/booking-setup`)}>
            Booking wizard setup
          </Button>
          {landingUrl && landingEnabled && (
            <Button variant="outline" size="sm" asChild>
              <RouterLink to={previewPath!} target="_blank" rel="noopener noreferrer">
                <Eye className="h-3.5 w-3.5 mr-1.5" /> Preview
              </RouterLink>
            </Button>
          )}
          <Button onClick={handleSave} disabled={saving} size="sm">
            {saving ? <Loader2 className="h-4 w-4 animate-spin mr-1.5" /> : <Save className="h-4 w-4 mr-1.5" />}
            {saving ? "Saving..." : "Save"}
          </Button>
        </div>
      </div>

      {trip?.group_landing_content?.proposal_config?.proposal_type === "event_group_v1" && (
        <Card className="mb-6">
          <CardContent className="pt-6">
            <p className="text-sm font-semibold">Wamsley-style event landing page</p>
            <p className="text-sm text-muted-foreground mt-1">This editor updates the page content. Click Preview to see the package comparison and weekend picker. Saving keeps this layout.</p>
          </CardContent>
        </Card>
      )}

      {/* ─── Two-column layout ────────────────────── */}
      <div className="landing-page-editor grid grid-cols-1 lg:grid-cols-[1fr_300px] gap-6 items-start">
        {/* ─── LEFT: Main Content ─────────────────── */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Landing Page Details</CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">

            {/* Page Title */}
            <div className="space-y-2">
              <Label className="text-sm font-medium">Page Title</Label>
              <Input
                placeholder={trip?.trip_name || "Join Our Amazing Group Trip!"}
                value={landingHeadline}
                onChange={(e) => setLandingHeadline(e.target.value)}
              />
            </div>

          {/* Hero Image */}
          <div className="space-y-3">
            <Label className="text-sm font-medium">Hero Image</Label>
            {heroImageUrl ? (
              <div className="relative group rounded-lg overflow-hidden border">
                <img src={heroImageUrl} alt="Landing page hero" className="w-full h-48 object-cover" />
                <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                  <Button size="sm" variant="secondary" onClick={() => heroFileRef.current?.click()} disabled={uploadingHero}>
                    {uploadingHero ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4 mr-1" />} Replace
                  </Button>
                  <Button size="sm" variant="destructive" onClick={handleRemoveHero}>
                    <X className="h-4 w-4 mr-1" /> Remove
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div
                  onPaste={handleHeroPaste}
                  tabIndex={0}
                  onClick={() => heroFileRef.current?.click()}
                  className="w-full h-32 rounded-lg border-2 border-dashed border-muted-foreground/25 hover:border-primary/50 transition-colors flex flex-col items-center justify-center gap-2 text-muted-foreground hover:text-primary cursor-pointer focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  {uploadingHero ? <Loader2 className="h-6 w-6 animate-spin" /> : (
                    <>
                      <ImagePlus className="h-5 w-5" />
                      <span className="text-sm font-medium">Upload or paste image</span>
                      <span className="text-xs flex items-center gap-1"><ClipboardPaste className="h-3 w-3" /> Ctrl+V / Cmd+V</span>
                    </>
                  )}
                </div>
                <div className="flex items-center gap-2 text-xs text-muted-foreground"><div className="flex-1 h-px bg-border" /><span>or</span><div className="flex-1 h-px bg-border" /></div>
                {showHeroUrlInput ? (
                  <div className="flex gap-2">
                    <Input placeholder="https://example.com/image.jpg" value={heroUrlInput} onChange={(e) => setHeroUrlInput(e.target.value)} className="text-sm" />
                    <Button size="sm" onClick={handleHeroUrlSubmit} disabled={!heroUrlInput.trim()}>Save</Button>
                    <Button size="sm" variant="ghost" onClick={() => { setShowHeroUrlInput(false); setHeroUrlInput(""); }}>Cancel</Button>
                  </div>
                ) : (
                  <Button variant="outline" size="sm" className="w-full" onClick={() => setShowHeroUrlInput(true)}>
                    <Link className="h-3.5 w-3.5 mr-1.5" /> Paste Image URL
                  </Button>
                )}
              </div>
            )}
            <input ref={heroFileRef} type="file" accept="image/*" className="hidden" onChange={handleHeroUpload} />
          </div>

          <Separator />

          {/* Overview */}
          <div className="space-y-3">
            <Label className="text-sm font-medium">Overview</Label>
            <div className="flex items-start gap-2 rounded-md border border-dashed border-primary/40 bg-primary/5 p-3">
              <Textarea
                value={aiIdea}
                onChange={(e) => setAiIdea(e.target.value)}
                placeholder="Brief idea for the overview, e.g. '7-night Mediterranean group cruise, highlight the private excursions and group dining'"
                className="min-h-[60px] flex-1 text-sm bg-background"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={generateOverview}
                disabled={aiGenerating}
              >
                {aiGenerating ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <Sparkles className="h-3.5 w-3.5 mr-1" />}
                Draft with AI
              </Button>
            </div>
            <div className="flex items-center gap-1 border rounded-md p-1 bg-muted/30">
              <Button type="button" variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={() => execFormat("bold")} title="Bold">
                <Bold className="h-3.5 w-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={() => execFormat("italic")} title="Italic">
                <Italic className="h-3.5 w-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={() => execFormat("underline")} title="Underline">
                <Underline className="h-3.5 w-3.5" />
              </Button>
              <Separator orientation="vertical" className="h-5 mx-1" />
              <Button type="button" variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={() => execFormat("insertUnorderedList")} title="Bullet List">
                <List className="h-3.5 w-3.5" />
              </Button>
              <Button type="button" variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={() => execFormat("insertOrderedList")} title="Numbered List">
                <ListOrdered className="h-3.5 w-3.5" />
              </Button>
            </div>
            <div
              ref={overviewRef}
              contentEditable
              onPaste={(e) => {
                e.preventDefault();
                document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
              }}
              suppressContentEditableWarning
              className="min-h-[200px] rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 prose prose-sm max-w-none"
              style={{ wordBreak: "break-word" }}
              data-placeholder="Share what makes this trip special — highlights, inclusions, what's planned..."
            />
          </div>

          <Separator />

          {/* Notice banner */}
          <div className="space-y-3">
            <Label className="text-sm font-medium">Notice Banner</Label>
            <p className="text-xs text-muted-foreground">
              A short notice shown in a band across the very top of the public page.
            </p>
            <Textarea
              value={noticeText}
              onChange={(e) => setNoticeText(e.target.value)}
              placeholder="e.g. Pre-paid gratuities are not included in your cruise fare — contact your advisor to arrange payment."
              className="min-h-[70px] text-sm"
            />
            <div className="flex items-center justify-between">
              <Label className="text-sm">Show notice banner</Label>
              <Switch checked={noticeEnabled} onCheckedChange={setNoticeEnabled} />
            </div>
          </div>

          <Separator />

          {/* Included in your trip */}
          <div className="space-y-3">
            <Label className="text-sm font-medium">Included in Your Trip</Label>
            <p className="text-xs text-muted-foreground">
              These appear as a collapsible "Included in your trip" list on the public page, right below the overview.
            </p>
            <div className="flex gap-2">
              <Input
                value={inclusionInput}
                onChange={(e) => setInclusionInput(e.target.value)}
                placeholder="e.g. 4-night cruise accommodation"
                className="text-sm"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    const v = inclusionInput.trim();
                    if (v) { setInclusions((prev) => [...prev, v]); setInclusionInput(""); }
                  }
                }}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  const v = inclusionInput.trim();
                  if (v) { setInclusions((prev) => [...prev, v]); setInclusionInput(""); }
                }}
                disabled={!inclusionInput.trim()}
              >
                <Plus className="h-3.5 w-3.5 mr-1" /> Add
              </Button>
            </div>
            {inclusions.length > 0 && (
              <ul className="space-y-1.5">
                {inclusions.map((item, idx) => (
                  <li key={idx} className="flex items-center gap-2 rounded-md border bg-muted/20 px-3 py-2 text-sm">
                    <span className="flex-1">{item}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-destructive"
                      onClick={() => setInclusions((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <Separator />

          {/* Celebration */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <Label className="text-sm font-medium">Celebration: countdown, cruise details &amp; photo slideshow</Label>
                <p className="text-xs text-muted-foreground">Counts down to the sail date. Photos of the guest of honor play as a slideshow.</p>
              </div>
              <Switch checked={!!celebration.enabled} onCheckedChange={(v) => updateCeleb({ enabled: v })} aria-label="Show celebration section" />
            </div>
            {celebration.enabled && (
              <div className="space-y-3 rounded-md border p-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div><Label className="text-xs">Guest of honor</Label><Input value={celebration.honoree_name || ""} onChange={(e) => updateCeleb({ honoree_name: e.target.value })} placeholder="Claire" /></div>
                  <div><Label className="text-xs">Occasion</Label><Input value={celebration.occasion || ""} onChange={(e) => updateCeleb({ occasion: e.target.value })} placeholder="60th birthday" /></div>
                  <div><Label className="text-xs">Cruise line</Label><Input value={celebration.cruise_line || ""} onChange={(e) => updateCeleb({ cruise_line: e.target.value })} placeholder="Virgin Voyages" /></div>
                  <div><Label className="text-xs">Ship</Label><Input value={celebration.ship_name || ""} onChange={(e) => updateCeleb({ ship_name: e.target.value })} placeholder="Valiant Lady" /></div>
                  <div><Label className="text-xs">Departure port</Label><Input value={celebration.embark_port || ""} onChange={(e) => updateCeleb({ embark_port: e.target.value })} /></div>
                  <div><Label className="text-xs">Boarding time (countdown target)</Label><Input type="time" value={celebration.embark_time || ""} onChange={(e) => updateCeleb({ embark_time: e.target.value })} /></div>
                </div>
                <div className="flex items-center justify-between">
                  <Label className="text-xs">Slideshow photos ({celebration.photos?.length || 0})</Label>
                  <Button type="button" size="sm" variant="outline" disabled={uploadingCeleb} onClick={() => celebFileRef.current?.click()}>
                    {uploadingCeleb ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <ImagePlus className="h-3.5 w-3.5 mr-1" />} Add photos
                  </Button>
                  <input ref={celebFileRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => uploadCelebPhotos(e.target.files)} />
                </div>
                {(celebration.photos?.length || 0) > 0 && (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                    {celebration.photos!.map((p, i) => (
                      <div key={p.id} className="space-y-1">
                        <div className="relative aspect-square overflow-hidden rounded-md border">
                          <img src={p.url} alt="" className="h-full w-full object-cover" />
                          <Button type="button" size="icon" variant="destructive" className="absolute right-1 top-1 h-6 w-6" aria-label="Remove photo"
                            onClick={() => updateCeleb({ photos: celebration.photos!.filter((x) => x.id !== p.id) })}>
                            <X className="h-3 w-3" />
                          </Button>
                        </div>
                        <Input className="h-7 text-xs" placeholder="Caption (optional)" value={p.caption || ""}
                          onChange={(e) => updateCeleb({ photos: celebration.photos!.map((x, j) => j === i ? { ...x, caption: e.target.value } : x) })} />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <Separator />

          {/* Featured Images */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <Label className="text-sm font-medium">Featured Images</Label>
              <div className="flex items-center gap-2">
                {showFeatureUrlInput ? null : (
                  <>
                    <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => setShowFeatureUrlInput(true)}>
                      <ClipboardPaste className="h-3.5 w-3.5 mr-1" /> Paste Image URL
                    </Button>
                    <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => setShowUnsplash(true)}>
                      <Search className="h-3.5 w-3.5 mr-1" /> Search Unsplash
                    </Button>
                    <Button size="sm" className="h-8 text-xs" onClick={() => featureFileRef.current?.click()} disabled={uploadingFeature}>
                      <ImagePlus className="h-3.5 w-3.5 mr-1" /> Add from library
                    </Button>
                  </>
                )}
              </div>
            </div>

            {showFeatureUrlInput && (
              <div className="flex gap-2">
                <Input placeholder="https://example.com/photo.jpg" value={featureUrlInput} onChange={(e) => setFeatureUrlInput(e.target.value)} className="text-sm" />
                <Button size="sm" onClick={handleFeatureUrlAdd} disabled={!featureUrlInput.trim()}>Add</Button>
                <Button size="sm" variant="ghost" onClick={() => { setShowFeatureUrlInput(false); setFeatureUrlInput(""); }}>Cancel</Button>
              </div>
            )}

            {/* Image gallery */}
            {featureImages.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {featureImages.map((img, idx) => (
                  <div
                    key={img.id}
                    data-img-idx={idx}
                    draggable
                    onDragStart={() => setDraggedImageIdx(idx)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (draggedImageIdx !== null && draggedImageIdx !== idx) {
                        setFeatureImages((prev) => {
                          const updated = [...prev];
                          const [moved] = updated.splice(draggedImageIdx, 1);
                          updated.splice(idx, 0, moved);
                          return updated;
                        });
                        setDraggedImageIdx(null);
                      }
                    }}
                    onDragEnd={() => setDraggedImageIdx(null)}
                    className={`relative group rounded-lg overflow-hidden border bg-muted/20 cursor-grab active:cursor-grabbing ${
                      draggedImageIdx === idx ? "opacity-50 ring-2 ring-primary" : ""
                    }`}
                  >
                    <img src={img.url} alt={img.caption || "Feature"} className="w-full h-28 object-cover" />
                    <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                      <Button size="sm" variant="destructive" className="h-7 px-2 text-xs" onClick={() => removeFeatureImage(img.id)}>
                        <Trash2 className="h-3 w-3 mr-1" /> Remove
                      </Button>
                    </div>
                    <div className="absolute top-1 left-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      <GripVertical className="h-4 w-4 text-white drop-shadow" />
                    </div>
                    <Input
                      placeholder="Caption (optional)"
                      value={img.caption || ""}
                      onChange={(e) => updateFeatureCaption(img.id, e.target.value)}
                      className="text-xs border-0 border-t rounded-none h-7 bg-background/80"
                    />
                  </div>
                ))}
              </div>
            )}

            {/* Drop zone */}
            <div
              onDragOver={(e) => { e.preventDefault(); if (draggedImageIdx === null) setDragOverFeature(true); }}
              onDragLeave={() => setDragOverFeature(false)}
              onDrop={(e) => { setDragOverFeature(false); handleFeatureDrop(e); }}
              onPaste={handleFeaturePaste}
              tabIndex={0}
              className={`w-full rounded-lg border-2 border-dashed transition-colors flex flex-col items-center justify-center gap-1 text-muted-foreground p-4 focus:outline-none focus:ring-2 focus:ring-ring ${
                dragOverFeature
                  ? "border-primary bg-primary/5 text-primary"
                  : "border-muted-foreground/25 hover:border-primary/50 hover:text-primary"
              }`}
            >
              {uploadingFeature ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <>
                  <ImagePlus className="h-5 w-5" />
                  <span className="text-sm">Add photos</span>
                </>
              )}
            </div>
            <input ref={featureFileRef} type="file" accept="image/*" className="hidden" onChange={handleFeatureUpload} />
          </div>

          <Separator />

          {/* Additional Sections */}
          <div className="space-y-3">
            <Label className="text-sm font-medium">Additional Information</Label>
            <p className="text-xs text-muted-foreground">
              Add extra sections for details like pricing, included items, travel tips, etc.
            </p>

            {additionalSections.map((section, idx) => (
              <div key={section.id} className="space-y-2 p-4 border rounded-lg bg-muted/10 relative group">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                    Section {idx + 1}
                  </span>
                  <div className="flex-1" />
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 w-7 p-0 opacity-0 group-hover:opacity-100 transition-opacity text-destructive hover:text-destructive"
                    onClick={() => removeSection(section.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
                <Input
                  placeholder="Section Title"
                  value={section.title}
                  onChange={(e) => updateSection(section.id, "title", e.target.value)}
                  className="font-medium"
                />
                <Textarea
                  placeholder="Section content..."
                  value={section.content}
                  onChange={(e) => updateSection(section.id, "content", e.target.value)}
                  rows={4}
                />
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={!!section.rsvp_enabled}
                    onChange={(e) => updateSection(section.id, "rsvp_enabled", e.target.checked)} />
                  Collect RSVPs and headcount for this event
                </label>
                {section.rsvp_enabled && tripId && <EventRsvpList tripId={tripId} sectionId={section.id} />}
              </div>
            ))}

            <Button variant="outline" className="w-full" onClick={addSection}>
              <Plus className="h-4 w-4 mr-2" /> Add Section
            </Button>
          </div>

          </CardContent>
        </Card>

        <div className="sticky top-8">
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Settings</CardTitle>
            </CardHeader>
            <CardContent className="space-y-6">

              {/* Enable Landing Page */}
              <div className="flex items-center justify-between">
                <Label className="text-sm">Enable landing page</Label>
                <Switch checked={landingEnabled} onCheckedChange={handleToggle} />
              </div>

              {/* Public URL */}
              {landingUrl && (
                <div className="space-y-2">
                  <Label className="text-xs text-muted-foreground">Public URL</Label>
                  <div className="flex items-center gap-1.5">
                    <Input readOnly value={landingUrl} className="text-xs font-mono h-8" onClick={(e) => (e.target as HTMLInputElement).select()} />
                    <Button size="icon" variant="outline" className="h-8 w-8 shrink-0" onClick={copyUrl}>
                      <Copy className="h-3 w-3" />
                    </Button>
                  </div>
                </div>
              )}

              {/* Facebook Share */}
              {landingUrl && (
                <div className="space-y-2">
                  <Label className="text-xs text-muted-foreground">Share to Facebook</Label>
                  <p className="text-xs text-muted-foreground">
                    Posts the public URL above. Facebook only trusts links on your own domain, so always share the Public URL — attach the hero image to the post for the best-looking card.
                  </p>
                  <Button variant="outline" size="sm" className="w-full" onClick={openFacebookShare}>
                    <Facebook className="h-3.5 w-3.5 mr-1.5" /> Share on Facebook
                  </Button>
                </div>
              )}

              <Separator />

              {/* Self Service Signup */}
              <div className="space-y-3">
                <h3 className="text-sm font-semibold">Self Service Signup</h3>
                <p className="text-xs text-muted-foreground">
                  Automatically create sub-trips when a client fills out your signup form. They'll also see their selections and be able to make payments that are made.
                </p>

                <div className="space-y-2">
                  <Label className="text-xs text-muted-foreground">Button Label</Label>
                  <Input
                    placeholder="Sign Up Now"
                    value={signupButtonLabel}
                    onChange={(e) => setSignupButtonLabel(e.target.value)}
                    className="h-8 text-sm"
                  />
                </div>

                <button
                  onClick={() => navigate(`/trips/${tripId}`)}
                  className="flex items-center gap-1 text-sm text-primary hover:underline"
                >
                  Edit Signup Form <ChevronRight className="h-3.5 w-3.5" />
                </button>

                <div className="flex items-center justify-between">
                  <Label className="text-sm">Enable sign up</Label>
                  <Switch checked={signupEnabled} onCheckedChange={setSignupEnabled} />
                </div>
              </div>

              <Separator />

              {/* Custom Call to Action */}
              <div className="space-y-3">
                <h3 className="text-sm font-semibold">Custom Call to Action</h3>
                <p className="text-xs text-muted-foreground">
                  Display a custom call to action, separate from self service signup.
                </p>

                <div className="space-y-2">
                  <Label className="text-xs text-muted-foreground">Button Label</Label>
                  <Input
                    placeholder="Learn More"
                    value={ctaButtonLabel}
                    onChange={(e) => setCtaButtonLabel(e.target.value)}
                    className="h-8 text-sm"
                  />
                </div>

                <div className="space-y-2">
                  <Label className="text-xs text-muted-foreground">Link</Label>
                  <Input
                    placeholder="https://..."
                    value={ctaLink}
                    onChange={(e) => setCtaLink(e.target.value)}
                    className="h-8 text-sm"
                  />
                </div>

                <div className="flex items-center justify-between">
                  <Label className="text-sm">Enable call to action</Label>
                  <Switch checked={ctaEnabled} onCheckedChange={setCtaEnabled} />
                </div>
              </div>

            </CardContent>
          </Card>

          {tripId && <GroupPayAdminCard tripId={tripId} />}

          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-lg">Public Website</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-xs text-muted-foreground">
                Show this trip on crestwellgetaways.com/upcoming-trips. Only dates, prices, deposit, cabins and what you enter on this page are shown. No guest or payment information is ever published.
              </p>
              <div className="flex items-center justify-between">
                <Label className="text-sm">List on public website</Label>
                <Switch checked={publicListing} onCheckedChange={setPublicListing} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Collection</Label>
                <select
                  value={publicCollection}
                  onChange={(e) => setPublicCollection(e.target.value)}
                  className="h-8 w-full rounded-md border bg-background px-2 text-sm"
                >
                  <option value="">No collection</option>
                  {PUBLIC_COLLECTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Web address (slug)</Label>
                <Input
                  placeholder="alaska-discovery-2027"
                  value={publicSlug}
                  onChange={(e) => setPublicSlug(e.target.value)}
                  className="h-8 text-sm"
                />
                {publicSlug && (
                  <p className="text-[11px] text-muted-foreground break-all">crestwellgetaways.com/upcoming-trips/{publicSlug.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}</p>
                )}
              </div>
              <Button size="sm" className="w-full" onClick={handleSaveListing} disabled={savingListing}>
                {savingListing ? <Loader2 className="h-4 w-4 animate-spin mr-1.5" /> : null}
                Save website listing
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>

      <UnsplashPicker
        open={showUnsplash}
        onOpenChange={setShowUnsplash}
        defaultQuery={trip?.destination || trip?.title || ""}
        onSelect={(url) => setFeatureImages((prev) => [...prev, { id: generateId(), url }])}
      />
    </DashboardLayout>
  );
};

export default GroupLandingBuilder;

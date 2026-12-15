import { useState, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { Upload, Loader2, X, ImageIcon } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";

interface CompanyLogoUploadProps {
  companyId: string;
  currentLogoUrl: string | null;
}

export function CompanyLogoUpload({ companyId, currentLogoUrl }: CompanyLogoUploadProps) {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const uploadLogo = async (file: File) => {
    if (!file.type.startsWith("image/")) {
      toast.error("Please upload an image file");
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      toast.error("Image must be under 2MB");
      return;
    }

    setUploading(true);
    const ext = file.name.split(".").pop();
    const path = `${companyId}/logo.${ext}`;

    const { error: uploadError } = await supabase.storage
      .from("company-logos")
      .upload(path, file, { upsert: true });

    if (uploadError) {
      toast.error(uploadError.message);
      setUploading(false);
      return;
    }

    const { data: urlData } = supabase.storage
      .from("company-logos")
      .getPublicUrl(path);

    const logoUrl = `${urlData.publicUrl}?t=${Date.now()}`;

    const { error: updateError } = await supabase
      .from("companies")
      .update({ logo_url: logoUrl })
      .eq("id", companyId);

    setUploading(false);

    if (updateError) {
      toast.error(updateError.message);
    } else {
      toast.success("Logo uploaded");
      queryClient.invalidateQueries({ queryKey: ["admin-companies"] });
    }
  };

  const removeLogo = async () => {
    const { error } = await supabase
      .from("companies")
      .update({ logo_url: null })
      .eq("id", companyId);

    if (error) toast.error(error.message);
    else {
      toast.success("Logo removed");
      queryClient.invalidateQueries({ queryKey: ["admin-companies"] });
    }
  };

  return (
    <div className="flex items-center gap-3">
      <div className="h-12 w-12 rounded-lg border border-border bg-muted/30 flex items-center justify-center overflow-hidden">
        {currentLogoUrl ? (
          <img src={currentLogoUrl} alt="Logo" className="h-full w-full object-contain" />
        ) : (
          <ImageIcon className="h-5 w-5 text-muted-foreground/40" />
        )}
      </div>
      <div className="flex gap-1.5">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => e.target.files?.[0] && uploadLogo(e.target.files[0])}
        />
        <Button
          size="sm"
          variant="outline"
          className="h-7 text-[11px] gap-1"
          onClick={() => fileInputRef.current?.click()}
          disabled={uploading}
        >
          {uploading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Upload className="h-3 w-3" />}
          {currentLogoUrl ? "Change" : "Upload Logo"}
        </Button>
        {currentLogoUrl && (
          <Button size="sm" variant="ghost" className="h-7 text-[11px] text-muted-foreground hover:text-destructive" onClick={removeLogo}>
            <X className="h-3 w-3" />
          </Button>
        )}
      </div>
    </div>
  );
}

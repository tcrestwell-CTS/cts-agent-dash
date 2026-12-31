ALTER TABLE public.group_pay_pages ADD COLUMN qr_image_path text;
UPDATE public.group_pay_pages
SET qr_image_path = '/__l5e/assets-v1/dbb3ddbc-f050-4c80-bbd9-012907681c0f/claire-tour-pay-qr.png'
WHERE trip_id = '85a455bc-22cb-4b03-8a7a-941aaa400477';
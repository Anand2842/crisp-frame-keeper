begin;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
  values('assessment-images','assessment-images',false,2000000,array['image/png','image/jpeg','image/webp'])
  on conflict(id) do nothing;

drop function if exists public.assessment_image_access(uuid,uuid);
create or replace function public.assessment_image_access(actor uuid, target uuid, device uuid) returns boolean
language sql security definer set search_path=pg_catalog as $$
  select exists(select 1 from assessment.profiles p where p.id=actor and p.enabled and (
    p.role='admin' or exists(select 1
      from assessment.test_attempts a left join assessment.result_publications r on r.test_id=a.test_id
      where a.candidate_id=p.id and ((a.status='in_progress' and a.expires_at>clock_timestamp()
        and a.session_id=device and assessment.camera_allowed(a,clock_timestamp())) or
        (r.published_at is not null and r.review and a.result is not null))
        and a.question_order @> jsonb_build_array(jsonb_build_object('image','/api/v1/media/' || target))
    )))
$$;
revoke execute on function public.assessment_image_access(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.assessment_image_access(uuid,uuid,uuid) to service_role;
commit;

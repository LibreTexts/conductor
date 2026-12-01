export type ClientConfig = {
    env: string;
    main_commons_url: string;
    instructor_verification_url: string;
    central_identity_base_url: string;
    h5p_embed_origin: string;
    h5p_authoring_enabled?: boolean;
    reference_manager_enabled?: boolean;
    donate_url?: string;
};
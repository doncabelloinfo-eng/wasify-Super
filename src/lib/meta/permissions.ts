/** Every permission the token needs, and what stops working without it. */
export const META_PERMISSIONS: Record<string, string> = {
  whatsapp_business_messaging: 'sending and receiving WhatsApp messages',
  whatsapp_business_management: 'WhatsApp numbers and templates',
  leads_retrieval: 'reading the leads',
  pages_show_list: 'finding the Page',
  pages_read_engagement: 'reading the Page',
  pages_manage_metadata: 'leads arriving within seconds',
  pages_manage_ads: 'reading the lead forms',
  ads_management: 'lead quality back to Meta',
  business_management: 'finding your accounts by name',
}

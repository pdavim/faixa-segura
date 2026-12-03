/**
 * Portuguese Forestry Provider Verification Service (FS-059)
 * Implements official Autoridade Tributária Modulo-11 NIF check-digit math,
 * CAE Rev.3/4 forestry code verification (02400 / 02100 / 02200 / 81300),
 * ICNF forestry operator registry format validation, and RC Exploitation Insurance check.
 */

export interface NifValidationResult {
  valid: boolean;
  sanitizedNif: string;
  entityTypePt: string;
  reasonPt?: string;
}

const VALID_FIRST_DIGITS = new Set(['1', '2', '3', '5', '6', '7', '8', '9']);

export function validatePortugueseNifModulo11(rawNif: string): NifValidationResult {
  const digits = (rawNif || '').replace(/\D/g, '');
  if (digits.length !== 9) {
    return {
      valid: false,
      sanitizedNif: digits,
      entityTypePt: 'Desconhecido',
      reasonPt: 'O NIF português tem obrigatoriamente 9 dígitos numéricos.',
    };
  }

  if (/^(\d)\1{8}$/.test(digits)) {
    return {
      valid: false,
      sanitizedNif: digits,
      entityTypePt: 'Inválido',
      reasonPt: 'Sequência repetida inválida.',
    };
  }

  const first = digits[0];
  if (!VALID_FIRST_DIGITS.has(first)) {
    return {
      valid: false,
      sanitizedNif: digits,
      entityTypePt: 'Inválido',
      reasonPt: `Prefixo ${first} não atribuído pela Autoridade Tributária.`,
    };
  }

  let weightedSum = 0;
  for (let i = 0; i < 8; i++) {
    weightedSum += Number(digits[i]) * (9 - i);
  }
  const remainder = weightedSum % 11;
  const expectedCheckDigit = remainder < 2 ? 0 : 11 - remainder;
  const actualCheckDigit = Number(digits[8]);

  if (expectedCheckDigit !== actualCheckDigit) {
    return {
      valid: false,
      sanitizedNif: digits,
      entityTypePt: 'Dígito de Controlo Inválido',
      reasonPt: `Dígito de controlo Módulo 11 inválido (esperado ${expectedCheckDigit}, recebido ${actualCheckDigit}).`,
    };
  }

  const entityTypePt =
    first === '5'
      ? 'Pessoa Coletiva / Sociedade Comercial'
      : first === '6'
        ? 'Organismo Público / Junta de Freguesia'
        : first === '7'
          ? 'Herança Indivisa / Condomínio'
          : 'Empresário em Nome Individual / Pessoa Singular';

  return {
    valid: true,
    sanitizedNif: digits,
    entityTypePt,
  };
}

export interface ProviderCredentialAuditInput {
  nif: string;
  caeCode: string;
  icnfOperatorCode?: string;
  rcInsurancePolicyNumber?: string;
  hasRcInsurance: boolean;
}

export interface ProviderCredentialAuditResult {
  approved: boolean;
  nifResult: NifValidationResult;
  caeAuthorized: boolean;
  caeDescriptionPt: string;
  icnfCredentialValid: boolean;
  rcPolicyValid: boolean;
  badgesPt: string[];
  errorsPt: string[];
}

const AUTHORIZED_FORESTRY_CAES: Record<string, string> = {
  '02400': 'Atividades dos serviços relacionados com a silvicultura e exploração florestal',
  '02100': 'Silvicultura e outras atividades florestais',
  '02200': 'Exploração florestal',
  '81300': 'Atividades de plantação e manutenção de jardins e faixas periurbanas',
};

export function auditProviderCredentials(
  input: ProviderCredentialAuditInput
): ProviderCredentialAuditResult {
  const errorsPt: string[] = [];
  const badgesPt: string[] = [];

  const nifResult = validatePortugueseNifModulo11(input.nif);
  if (!nifResult.valid) {
    errorsPt.push(nifResult.reasonPt || 'NIF inválido segundo o algoritmo Módulo 11 da AT.');
  } else {
    badgesPt.push(`NIF AT Módulo 11 Verificado (${nifResult.entityTypePt})`);
  }

  const cleanCae = (input.caeCode || '').replace(/\D/g, '').padStart(5, '0');
  const caeDesc = AUTHORIZED_FORESTRY_CAES[cleanCae];
  const caeAuthorized = Boolean(caeDesc);
  if (!caeAuthorized) {
    errorsPt.push(
      `CAE ${cleanCae || 'vazio'} fora do escopo florestal SGIFR (autorizados: 02400, 02100, 02200, 81300).`
    );
  } else {
    badgesPt.push(`CAE ${cleanCae} Autorizado`);
  }

  const cleanIcnf = (input.icnfOperatorCode || '').trim().toUpperCase();
  const icnfCredentialValid =
    !cleanIcnf || /^(ICNF|OF|SAP)-[A-Z0-9-]{4,18}$/.test(cleanIcnf);
  if (cleanIcnf && !icnfCredentialValid) {
    errorsPt.push('Código de Operador Florestal ICNF inválido (ex.: ICNF-OF-2026-412).');
  } else if (cleanIcnf) {
    badgesPt.push(`Registo Operador ICNF (${cleanIcnf})`);
  }

  const cleanPolicy = (input.rcInsurancePolicyNumber || '').trim();
  const rcPolicyValid = Boolean(input.hasRcInsurance) && (!cleanPolicy || cleanPolicy.length >= 5);
  if (!input.hasRcInsurance) {
    errorsPt.push('Seguro de Responsabilidade Civil de Exploração Florestal ativo é obrigatório.');
  } else if (cleanPolicy && cleanPolicy.length < 5) {
    errorsPt.push('Número de apólice de Seguro RC demasiado curto.');
  } else {
    badgesPt.push(
      cleanPolicy
        ? `Seguro RC Exploração (${cleanPolicy})`
        : 'Seguro RC Exploração Declarado'
    );
  }

  return {
    approved: errorsPt.length === 0,
    nifResult,
    caeAuthorized,
    caeDescriptionPt: caeDesc || 'Não enquadrado',
    icnfCredentialValid,
    rcPolicyValid,
    badgesPt,
    errorsPt,
  };
}

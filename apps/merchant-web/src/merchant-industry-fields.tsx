import {
  findMerchantIndustry,
  merchantBusinessModes,
  merchantIndustries,
  type MerchantApplicationActivity,
  type MerchantBusinessMode,
} from '@ipoint/types';
import { FormField, Input, Select } from '@ipoint/ui';
import { useId, useState } from 'react';

export function MerchantIndustryFields({
  activity,
  defaultMode,
}: {
  activity?: MerchantApplicationActivity;
  defaultMode?: MerchantBusinessMode;
}) {
  const id = useId();
  const initial = activity?.industry_classification;
  const [primary, setPrimary] = useState<string>(initial?.primary ?? '');
  const [subcategory, setSubcategory] = useState(initial?.subcategory ?? '');
  const [secondary, setSecondary] = useState<string[]>([
    initial?.secondary[0] ?? '',
    initial?.secondary[1] ?? '',
  ]);
  const industry = findMerchantIndustry(primary);
  const hasOther = primary === 'other' || secondary.includes('other');

  return (
    <>
      <FormField label="Primary industry" htmlFor={`${id}-primary`}>
        <Select
          id={`${id}-primary`}
          name="primaryIndustry"
          required
          value={primary}
          onChange={(event) => {
            const value = event.target.value;
            setPrimary(value);
            setSubcategory('');
            setSecondary((current) =>
              current.map((code) => (code === value ? '' : code)),
            );
          }}
        >
          <option value="">Select primary industry</option>
          {merchantIndustries.map(({ code, label }) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
        </Select>
      </FormField>
      {industry && industry.subcategories.length > 0 ? (
        <FormField label="Industry subcategory" htmlFor={`${id}-subcategory`}>
          <Select
            id={`${id}-subcategory`}
            name="industrySubcategory"
            required
            value={subcategory}
            onChange={(event) => setSubcategory(event.target.value)}
          >
            <option value="">Select subcategory</option>
            {industry.subcategories.map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </Select>
        </FormField>
      ) : null}
      {secondary.map((selection, index) => {
        const fieldId = `${id}-secondary-${index + 1}`;
        return (
          <FormField
            key={fieldId}
            label={`Secondary industry ${index + 1} (optional)`}
            htmlFor={fieldId}
          >
            <Select
              id={fieldId}
              name="secondaryIndustry"
              value={selection}
              disabled={!primary}
              onChange={(event) => {
                const value = event.target.value;
                setSecondary((current) =>
                  current.map((code, position) =>
                    position === index ? value : code,
                  ),
                );
              }}
            >
              <option value="">No secondary industry</option>
              {merchantIndustries
                .filter(
                  ({ code }) =>
                    code !== primary && code !== secondary[1 - index],
                )
                .map(({ code, label }) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
            </Select>
          </FormField>
        );
      })}
      {hasOther ? (
        <FormField label="Other business activity" htmlFor={`${id}-other`}>
          <Input
            id={`${id}-other`}
            name="otherActivity"
            defaultValue={initial?.other_activity}
            required
            maxLength={200}
            pattern={String.raw`.*\S.*`}
          />
        </FormField>
      ) : null}
      <FormField label="Business mode (optional)" htmlFor={`${id}-mode`}>
        <Select
          id={`${id}-mode`}
          name="businessMode"
          defaultValue={activity?.business_mode ?? defaultMode ?? ''}
        >
          <option value="">Select business mode</option>
          {Object.entries(merchantBusinessModes).map(([code, label]) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
        </Select>
      </FormField>
    </>
  );
}
